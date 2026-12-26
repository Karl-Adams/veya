(() => {
  "use strict";

  const liveCache = new Map();
  const STORAGE_KEY = "veya_saved_research_v1";
  let activeSearchToken = 0;
  let activeSearchController = null;
  function stripHtml(html) {
    const temp = document.createElement("div");
    temp.innerHTML = html || "";
    return (temp.textContent || temp.innerText || "").replace(/\s+/g, " ").trim();
  }

  function getHostname(url, fallback = "web") {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return fallback;
    }
}
  function getCurrentPage() {
    const path = (window.location.pathname.split("/").pop() || "index.html").toLowerCase();
    return path || "index.html";
  }
  function createEl(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) continue;
      if (key === "className") {
        el.className = value;
      } else if (key === "dataset" && typeof value === "object") {
        for (const [dk, dv] of Object.entries(value)) {
          el.dataset[dk] = dv;
        }
      } else if (key === "hidden") {
        el.hidden = Boolean(value);
      } else {
        el.setAttribute(key, String(value));
      }
    }
    for (const child of children) {
      if (typeof child === "string") {
        el.appendChild(document.createTextNode(child));
      } else if (child) {
        el.appendChild(child);
      }
    }
    return el;
  }

  function readSavedResearch() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeSavedResearch(items) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 30)));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
  async function resolveWikipedia(query, signal) {
    const key = `wiki:${query.toLowerCase()}`;
    if (liveCache.has(key)) return liveCache.get(key);

    try {
      const searchUrl =
        "https://en.wikipedia.org/w/api.php?action=query&list=search" +
        `&srsearch=${encodeURIComponent(query)}&srlimit=8&format=json&origin=*`;

      const searchRes = await fetch(searchUrl, { signal });
      if (!searchRes.ok) return null;

      const searchData = await searchRes.json();
      const hits = searchData.query?.search || [];
      if (!hits.length) return null;

      const bestTitle = hits[0].title;
      const allTitles = hits.map((h) => h.title).join("|");

      const [summaryRes, metaRes] = await Promise.all([
        fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(bestTitle)}`, {
          headers: { Accept: "application/json" },
          signal
        }),
        fetch(
          "https://en.wikipedia.org/w/api.php?action=query&prop=pageimages|description" +
            `&titles=${encodeURIComponent(allTitles)}&pithumbsize=480&format=json&origin=*`,
          { signal }
        )
      ]);

      const summaryData = summaryRes.ok ? await summaryRes.json() : {};
      const metaData = metaRes.ok ? await metaRes.json() : {};

      const pageMeta = new Map();

      Object.values(metaData.query?.pages || {}).forEach((page) => {
        if (page.title) {
          pageMeta.set(page.title.toLowerCase(), {
            thumbnail: page.thumbnail?.source || "",
            description: page.description || ""
          });
        }
      });

      const relatedTopics = hits.map((hit) => {
        const meta = pageMeta.get(hit.title.toLowerCase()) || {};
        return {
          title: hit.title,
          snippet: stripHtml(hit.snippet),
          description: meta.description || "",
          thumbnail: meta.thumbnail || "",
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title)}`
        };
      });

      const result = {
        title: summaryData.title || bestTitle,
        description: summaryData.description || "Encyclopedia article",
        extract: summaryData.extract || stripHtml(hits[0].snippet) || "",
        url:
          summaryData.content_urls?.desktop?.page ||
          `https://en.wikipedia.org/wiki/${encodeURIComponent(summaryData.title || bestTitle)}`,
        thumbnail:
          summaryData.originalimage?.source ||
          summaryData.thumbnail?.source ||
          relatedTopics.find((t) => t.thumbnail)?.thumbnail ||
          "",
        sourceName: "Wikipedia",
        sourceDomain: "en.wikipedia.org",
        results: relatedTopics
      };

      liveCache.set(key, result);
      return result;
    } catch (error) {
      if (error.name === "AbortError") return null;
      return null;
    }
  }

  async function fetchFullWikipediaSections(title, signal) {
    const key = `wiki-sections:${title.toLowerCase()}`;
    if (liveCache.has(key)) return liveCache.get(key);

    try {
      const url =
        "https://en.wikipedia.org/w/api.php?action=query&prop=extracts" +
        `&titles=${encodeURIComponent(title)}&explaintext=1&format=json&origin=*`;

      const res = await fetch(url, { signal });
      if (!res.ok) return [];

      const data = await res.json();
      const page = Object.values(data.query?.pages || {})[0];
      const raw = page?.extract || "";
      if (!raw) return [];

      const parts = raw.split(/\n*(={2,4}\s*[^=]+?\s*={2,4})\n*/g);
      const sections = [];

      if (parts[0]?.trim()) {
        sections.push({ level: 2, title: "Overview", body: parts[0].trim() });
      }

      for (let i = 1; i < parts.length; i += 2) {
        const headingRaw = parts[i] || "";
        const body = (parts[i + 1] || "").trim();
        const match = headingRaw.match(/^(={2,4})\s*(.+?)\s*={2,4}$/);

        if (!match || !body) continue;

        const heading = match[2].trim();

        if (/^(see also|references|external links|further reading|notes)$/i.test(heading)) {
          continue;
        }

        sections.push({
          level: match[1].length,
          title: heading,
          body
        });
      }

      liveCache.set(key, sections);
      return sections;
    } catch (error) {
      if (error.name === "AbortError") return [];
      return [];
    }
  }

  async function resolveDuckDuckGo(query, signal) {
    const key = `ddg:${query.toLowerCase()}`;
    if (liveCache.has(key)) return liveCache.get(key);

    try {
      const url =
        `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}` +
        "&format=json&no_html=1&skip_disambig=0";

      const res = await fetch(url, { signal });
      if (!res.ok) return null;

      const data = await res.json();
      const topics = [];

      const flatten = (items) => {
        for (const item of items || []) {
          if (item.Text && item.FirstURL) {
            const iconUrl = item.Icon?.URL
              ? item.Icon.URL.startsWith("http")
                ? item.Icon.URL
                : `https://duckduckgo.com${item.Icon.URL}`
              : "";

            topics.push({
              title: item.Text.split(" - ")[0] || item.Text,
              snippet: item.Text,
              description: "",
              thumbnail: iconUrl,
              url: item.FirstURL
            });
          }

          if (item.Topics) flatten(item.Topics);
        }
      };

      flatten(data.RelatedTopics);

      if (!data.AbstractText && !topics.length) return null;

      const result = {
        title: data.Heading || query,
        description: data.AbstractSource || "Live web instant answer",
        extract: data.AbstractText || topics[0]?.snippet || "",
        url:
          data.AbstractURL ||
          topics[0]?.url ||
          `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
        thumbnail: data.Image || "",
        sourceName: data.AbstractSource || "DuckDuckGo",
        sourceDomain: getHostname(data.AbstractURL, "duckduckgo.com"),
        results: topics.slice(0, 8)
      };

      liveCache.set(key, result);
      return result;
    } catch (error) {
      if (error.name === "AbortError") return null;
      return null;
    }
  }

  async function resolveCommonsImages(query, signal) {
    const key = `commons:${query.toLowerCase()}`;
    if (liveCache.has(key)) return liveCache.get(key);

    try {
      const url =
        "https://commons.wikimedia.org/w/api.php?action=query&generator=search" +
        `&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}` +
        "&gsrlimit=9&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=600&format=json&origin=*";

      const res = await fetch(url, { signal });
      if (!res.ok) return [];

      const data = await res.json();
      const pages = Object.values(data.query?.pages || {});

      const items = pages
        .map((page) => {
          const info = page.imageinfo?.[0];
          const src = info?.thumburl || info?.url || "";

          if (!src) return null;

          const title = (page.title || "Image")
            .replace(/^File:/i, "")
            .replace(/\.[^.]+$/, "");

          return {
            title,
            src,
            url: info?.descriptionurl ||
              `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title)}`
          };
        })
        .filter(Boolean);

      liveCache.set(key, items);
      return items;
    } catch (error) {
      if (error.name === "AbortError") return [];
      return [];
    }
  }

  function ensureRelatedGalleryContainer() {
    let gallery = document.getElementById("related-photos-gallery");
    if (gallery) return gallery;

    const anchor =
      document.getElementById("knowledge-references-list") ||
      document.querySelector(".knowledge-sources") ||
      document.getElementById("knowledge-lead") ||
      document.getElementById("answerText");

    if (!anchor || !anchor.parentElement) return null;

    const wrapper = createEl("section", { id: "related-photos-section" }, [
      createEl("h3", {}, ["Related Topics & Photos"]),
      (gallery = createEl("div", { id: "related-photos-gallery" }))
    ]);

    anchor.parentElement.appendChild(wrapper);
    return gallery;
  }

  function renderRelatedPhotos(relatedTopics) {
    const gallery = ensureRelatedGalleryContainer();
    if (!gallery) return;

    gallery.replaceChildren();

    const withPhotos = (relatedTopics || [])
      .filter((item) => item.thumbnail)
      .slice(0, 6);

    if (!withPhotos.length) {
      gallery.parentElement.hidden = true;
      return;
    }

    gallery.parentElement.hidden = false;

    withPhotos.forEach((item) => {
      const caption = [createEl("strong", {}, [item.title])];

      if (item.description) {
        caption.push(createEl("small", {}, [item.description]));
      }

      const card = createEl(
        "button",
        { type: "button", dataset: { query: item.title } },
        [
          createEl("img", {
            src: item.thumbnail,
            alt: item.title,
            loading: "lazy"
          }),
          createEl("div", { style: "padding:8px 10px;" }, caption)
        ]
      );

      gallery.appendChild(card);
    });
  }

  function ensureFullArticleContainer() {
    let container = document.getElementById("full-wikipedia-article");
    if (container) return container;

    const anchor =
      document.getElementById("related-photos-section") ||
      document.querySelector(".knowledge-sources") ||
      document.getElementById("knowledge-lead") ||
      document.getElementById("answerText");

    if (!anchor || !anchor.parentElement) return null;

    container = createEl("article", { id: "full-wikipedia-article" });
    anchor.parentElement.appendChild(container);

    return container;
  }

  function renderFullWikipediaArticle(sections) {
    const container = ensureFullArticleContainer();
    if (!container) return;

    container.replaceChildren();
    if (!sections.length) return;

    const tocList = createEl("ul");

    sections.forEach((sec, idx) => {
      const id = `wiki-sec-${idx}`;
      const indent = sec.level > 2 ? `${(sec.level - 2) * 14}px` : "0";

      tocList.appendChild(
        createEl("li", { style: `margin-left:${indent};` }, [
          createEl("a", { href: `#${id}` }, [sec.title])
        ])
      );
    });

    container.appendChild(
      createEl("nav", { "aria-label": "Article contents" }, [
        createEl("strong", {}, ["Contents"]),
        tocList
      ])
    );

    sections.forEach((sec, idx) => {
      const id = `wiki-sec-${idx}`;

      const paragraphs = sec.body
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((text) => createEl("p", {}, [text]));

      container.appendChild(
        createEl("section", { id }, [
          createEl(sec.level === 2 ? "h2" : "h3", {}, [sec.title]),
          ...paragraphs
        ])
      );
    });
  }

  function setLoadingState(query) {
    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText("answerTitle", `Searching "${query}"…`);
    setText("answerText", "Fetching live Wikipedia article, sections, and related photos…");
    setText("knowledge-title", query);
    setText("knowledge-lead", "Loading live article summary…");

    const status = document.querySelector(".knowledge-status");
    if (status) status.textContent = "Searching live sources…";

    const fullArticle = document.getElementById("full-wikipedia-article");
    if (fullArticle) fullArticle.replaceChildren();
  }

  function applyLiveKnowledge(query, live) {
    if (!live) return;

    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText("answerTitle", live.title);
    setText("answerText", live.extract);
    setText("knowledge-title", live.title);
    setText("infobox-title", live.title);
    setText("knowledge-lead", live.extract);

    setText(
      "knowledge-history-copy",
      `Retrieved live from ${live.sourceName}. Scroll down for the full structured article and Table of Contents, or open the source link for citations.`
    );

    setText(
      "knowledge-products-copy",
      live.description
        ? `Classification: ${live.description}.`
        : "Live encyclopedia entry."
    );

    setText("infobox-type", live.description || "Reference topic");
    setText("infobox-industry", live.description || "General knowledge");
    setText("infobox-founded", "Not available from summary");
    setText("infobox-headquarters", "Not available from summary");
    setText("infobox-key", "Not available from summary");

    const status = document.querySelector(".knowledge-status");
    if (status) status.textContent = `Live source: ${live.sourceName}`;

    const heroImg =
      document.getElementById("knowledge-image") ||
      document.getElementById("infobox-image");

    if (heroImg) {
      if (live.thumbnail) {
        heroImg.src = live.thumbnail;
        heroImg.alt = live.title;
        heroImg.hidden = false;
      } else {
        heroImg.hidden = true;
      }
    }

    const keyItems = document.querySelectorAll(".key-facts li");

    if (keyItems.length) {
      const sentences = (live.extract || "")
        .replace(/\s+/g, " ")
        .split(/(?<=[.!?])\s+/)
        .filter((s) => s.length > 20);

      keyItems.forEach((item, index) => {
        item.textContent =
          sentences[index] ||
          (index === 0
            ? live.description || live.title
            : "Open the full article below for more details.");
      });
    }

    const references = document.getElementById("knowledge-references-list");

    if (references) {
      references.replaceChildren();

      const entries = live.results?.length
        ? live.results
        : [{ title: `${live.title} — ${live.sourceName}`, url: live.url }];

      entries.forEach((entry) => {
        references.appendChild(
          createEl("li", {}, [
            createEl(
              "a",
              {
                href: entry.url,
                target: "_blank",
                rel: "noopener noreferrer"
              },
              [entry.title]
            )
          ])
        );
      });
    }

    renderRelatedPhotos(live.results);

    const sourceLinks = document.querySelectorAll(".sources-card a");

    if (sourceLinks.length) {
      const sources = [
        [live.sourceName, live.sourceDomain, live.url],
        [
          "Britannica",
          "britannica.com",
          `https://www.britannica.com/search?query=${encodeURIComponent(query)}`
        ],
        [
          "Google Scholar",
          "scholar.google.com",
          `https://scholar.google.com/scholar?q=${encodeURIComponent(query)}`
        ]
      ];

      sourceLinks.forEach((link, idx) => {
        const [name, domain, url] = sources[idx] || sources[0];

        link.href = url;

        const strong = link.querySelector("strong");
        const small = link.querySelector("small");

        if (strong) strong.textContent = name;
        if (small) small.textContent = domain;
      });
    }

    const followButtons = document.querySelectorAll(".follow-ups button");

    if (followButtons.length) {
      const followUps = [
        `History of ${live.title}`,
        `${live.title} overview`,
        `Latest developments in ${live.title}`
      ];

      followButtons.forEach((btn, idx) => {
        const label = followUps[idx];

        if (!label) {
          btn.hidden = true;
          return;
        }

        btn.hidden = false;
        btn.textContent = label;
        btn.dataset.query = label;
      });
    }

    document.querySelectorAll(".knowledge-nav a").forEach((link) => {
      const isMatch =
        (link.dataset.query || "").toLowerCase() === query.toLowerCase();

      link.classList.toggle("active", isMatch);
    });
  }

  async function updateWebResults(query, live) {
    const panel = document.querySelector('.tab-panel[data-tab="Web"]');
    if (!panel) return;

    const hits = live?.results?.length
      ? live.results
      : [
          {
            title: `Wikipedia search: ${query}`,
            snippet: "Browse encyclopedia articles matching your query.",
            url: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(query)}`
          }
        ];

    panel.replaceChildren();

    hits.forEach((hit) => {
      panel.appendChild(
        createEl(
          "a",
          {
            href: hit.url,
            target: "_blank",
            rel: "noopener noreferrer"
          },
          [
            createEl("span", {}, [getHostname(hit.url, "en.wikipedia.org")]),
            createEl("h2", {}, [hit.title]),
            createEl("p", {}, [hit.snippet || "Open external reference."])
          ]
        )
      );
    });
  }

  async function updateImageResults(query, live, signal, token) {
    const panel = document.querySelector('.tab-panel[data-tab="Images"]');
    if (!panel) return;

    const commons = await resolveCommonsImages(query, signal);

    if (signal?.aborted || (token && token !== activeSearchToken)) return;

    const fallback = (live?.results || [])
      .filter((r) => r.thumbnail)
      .map((r) => ({
        title: r.title,
        src: r.thumbnail,
        url: r.url
      }));

    const photos = (commons.length ? commons : fallback).slice(0, 9);

    panel.replaceChildren();

    if (!photos.length) {
      panel.appendChild(
        createEl(
          "a",
          {
            href: `https://commons.wikimedia.org/w/index.php?search=${encodeURIComponent(query)}`,
            target: "_blank",
            rel: "noopener noreferrer"
          },
          [
            createEl("img", { src: "assets/space.svg", alt: query }),
            createEl("span", {}, [`Search Wikimedia Commons for "${query}"`])
          ]
        )
      );

      return;
    }

    photos.forEach((photo) => {
      panel.appendChild(
        createEl(
          "a",
          {
            href: photo.url,
            target: "_blank",
            rel: "noopener noreferrer"
          },
          [
            createEl("img", {
              src: photo.src,
              alt: photo.title,
              loading: "lazy"
            }),
            createEl("span", {}, [photo.title])
          ]
        )
      );
    });
  }

  function updateVideoResults(query) {
    const panel = document.querySelector('.tab-panel[data-tab="Videos"]');
    if (!panel) return;

    panel.replaceChildren(
      createEl(
        "a",
        {
          href: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
          target: "_blank",
          rel: "noopener noreferrer"
        },
        [
          createEl("span", {}, ["youtube.com"]),
          createEl("h2", {}, [`YouTube — ${query}`]),
          createEl("p", {}, [
            "Watch lectures, explainers, and documentaries on this topic."
          ])
        ]
      ),
      createEl(
        "a",
        {
          href: `https://www.ted.com/search?q=${encodeURIComponent(query)}`,
          target: "_blank",
          rel: "noopener noreferrer"
        },
        [
          createEl("span", {}, ["ted.com"]),
          createEl("h2", {}, [`TED Talks — ${query}`]),
          createEl("p", {}, [
            "Explore talks and presentations related to this topic."
          ])
        ]
      )
    );
  }

  function updateAssistantContext(query, live) {
    const messages = document.getElementById("assistantMessages");
    if (!messages || !live?.extract) return;

    const existing = messages.querySelector('[data-context="true"]');
    if (existing) existing.remove();

    messages.appendChild(
      createEl(
        "div",
        {
          className: "assistant-message assistant-message-veya",
          dataset: { context: "true" }
        },
        [
          createEl("strong", {}, ["VEYA"]),
          createEl("p", {}, [
            `Loaded live context for "${live.title}": ${live.extract.slice(0, 320)}…`
          ])
        ]
      )
    );
  }

  async function performLiveSearch(query) {
    const cleaned = query.trim();
    if (!cleaned) return null;

    if (activeSearchController) {
      activeSearchController.abort();
    }

    activeSearchController = new AbortController();

    const { signal } = activeSearchController;
    const token = ++activeSearchToken;

    setLoadingState(cleaned);

    const [wiki, ddg] = await Promise.all([
      resolveWikipedia(cleaned, signal),
      resolveDuckDuckGo(cleaned, signal)
    ]);

    if (signal.aborted || token !== activeSearchToken) return null;

    const live =
      wiki?.extract
        ? wiki
        : ddg?.extract
          ? ddg
          : {
              title: cleaned,
              description: "No instant summary found",
              extract: `No instant Wikipedia or web summary was found for "${cleaned}". Use the links below to search directly.`,
              url: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(cleaned)}`,
              thumbnail: "",
              sourceName: "Web Search",
              sourceDomain: "en.wikipedia.org",
              results: [
                {
                  title: `Search Wikipedia for "${cleaned}"`,
                  snippet: "Open full Wikipedia search results.",
                  url: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(cleaned)}`
                }
              ]
            };

    applyLiveKnowledge(cleaned, live);

    const saved = readSavedResearch();

    const nextSaved = [
      {
        query: cleaned,
        title: live.title,
        url: live.url,
        updatedAt: new Date().toISOString()
      },
      ...saved.filter(
        (item) => item.title.toLowerCase() !== live.title.toLowerCase()
      )
    ];

    writeSavedResearch(nextSaved);

    const sections = wiki?.title
      ? await fetchFullWikipediaSections(wiki.title, signal)
      : [];

    if (signal.aborted || token !== activeSearchToken) return null;

    renderFullWikipediaArticle(sections);

    updateWebResults(cleaned, live);
    updateImageResults(cleaned, live, signal, token);
    updateVideoResults(cleaned);
    updateAssistantContext(cleaned, live);

    return live;
  }

  function switchSearchTab(tabName) {
    const buttons = document.querySelectorAll(".inner-tabs button");
    const panels = document.querySelectorAll(".tab-panel");

    if (!buttons.length || !panels.length) return;

    buttons.forEach((btn) => {
      const active = btn.textContent.trim() === tabName;

      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    panels.forEach((panel) => {
      panel.hidden = panel.dataset.tab !== tabName;
    });
  }

  function initTabsAndChat() {
    document.querySelectorAll(".inner-tabs button").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchSearchTab(btn.textContent.trim());
      });
    });

    const assistantForm = document.getElementById("assistantForm");
    const assistantInput = document.getElementById("assistantInput");
    const assistantMessages = document.getElementById("assistantMessages");

    if (assistantForm && assistantInput && assistantMessages) {
      assistantForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const prompt = assistantInput.value.trim();
        if (!prompt) return;

        assistantMessages.appendChild(
          createEl(
            "div",
            { className: "assistant-message assistant-message-user" },
            [
              createEl("strong", {}, ["You"]),
              createEl("p", {}, [prompt])
            ]
          )
        );

        assistantInput.value = "";

        const reply = await resolveWikipedia(prompt);

        assistantMessages.appendChild(
          createEl(
            "div",
            { className: "assistant-message assistant-message-veya" },
            [
              createEl("strong", {}, ["VEYA"]),
              createEl("p", {}, [
                reply?.extract ||
                  `I couldn't find a direct summary for "${prompt}". Try opening the Web tab for broader results.`
              ])
            ]
          )
        );

        assistantMessages.scrollTop = assistantMessages.scrollHeight;
      });
    }
  }

  function initNavigationAndMenus() {
    const bindToggle = (btnSelector, navSelector) => {
      const btn = document.querySelector(btnSelector);
      const nav = document.querySelector(navSelector);

      if (!btn || !nav) return;

      btn.addEventListener("click", () => {
        const isOpen = nav.classList.toggle("open");

        btn.classList.toggle("open", isOpen);
        btn.setAttribute("aria-expanded", String(isOpen));
      });

      nav.querySelectorAll("a, button").forEach((item) => {
        item.addEventListener("click", () => {
          nav.classList.remove("open");
          btn.classList.remove("open");
          btn.setAttribute("aria-expanded", "false");
        });
      });
    };

    bindToggle(".menu-button", ".mobile-nav");
    bindToggle(".inner-menu-button", ".inner-mobile-nav");

    const appsButton = document.querySelector(".apps-button");
    const appsMenu = document.querySelector(".apps-menu");

    if (appsButton && appsMenu) {
      appsButton.addEventListener("click", (event) => {
        event.stopPropagation();

        const open = appsMenu.classList.toggle("open");
        appsButton.setAttribute("aria-expanded", String(open));
      });

      document.addEventListener("click", (event) => {
        if (!appsMenu.contains(event.target) && event.target !== appsButton) {
          appsMenu.classList.remove("open");
          appsButton.setAttribute("aria-expanded", "false");
        }
      });
    }

    const categoryGrid = document.querySelector(".category-grid");

    document.querySelector(".category-next")?.addEventListener("click", () => {
      categoryGrid?.scrollBy({ left: 300, behavior: "smooth" });
    });

    document.querySelector(".category-prev")?.addEventListener("click", () => {
      categoryGrid?.scrollBy({ left: -300, behavior: "smooth" });
    });
  }

  function initAuthModal() {
    let backdrop = document.querySelector(".modal-backdrop");

    if (!backdrop) {
      backdrop = createEl(
        "div",
        {
          className: "modal-backdrop",
          "aria-hidden": "true"
        },
        [
          createEl(
            "div",
            {
              className: "auth-modal",
              role: "dialog",
              "aria-modal": "true"
            },
            [
              createEl(
                "button",
                {
                  className: "modal-close",
                  type: "button",
                  "aria-label": "Close"
                },
                ["×"]
              ),
              createEl("h2", { id: "modalTitle" }, ["Welcome to VEYA"]),
              createEl(
                "p",
                { id: "modalCopy" },
                ["Sign in to save your discoveries."]
              ),
              createEl(
                "form",
                { id: "authForm" },
                [
                  createEl("label", { for: "email" }, ["Email address"]),
                  createEl("input", {
                    id: "email",
                    type: "email",
                    required: "true"
                  }),
                  createEl("label", { for: "password" }, ["Password"]),
                  createEl("input", {
                    id: "password",
                    type: "password",
                    minlength: "6",
                    required: "true"
                  }),
                  createEl(
                    "button",
                    { type: "submit", id: "authSubmit" },
                    ["Continue"]
                  )
                ]
              )
            ]
          )
        ]
      );

      document.body.appendChild(backdrop);
    }

    const modalTitle = document.getElementById("modalTitle");
    const modalCopy = document.getElementById("modalCopy");
    const authSubmit = document.getElementById("authSubmit");
    const emailInput = document.getElementById("email");
    const authForm = document.getElementById("authForm");

    const closeModal = () => {
      backdrop.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
    };

    document.querySelectorAll("[data-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const isSignup = btn.dataset.modal === "signup";

        if (modalTitle) {
          modalTitle.textContent = isSignup
            ? "Create your VEYA account"
            : "Welcome back";
        }

        if (modalCopy) {
          modalCopy.textContent = isSignup
            ? "Save searches and build a personal library."
            : "Sign in to save your discoveries.";
        }

        if (authSubmit) {
          authSubmit.textContent = isSignup
            ? "Create account"
            : "Continue";
        }

        backdrop.classList.add("open");
        backdrop.setAttribute("aria-hidden", "false");

        emailInput?.focus();
      });
    });

    document.querySelector(".modal-close")?.addEventListener("click", closeModal);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeModal();
    });

    authForm?.addEventListener("submit", (e) => {
      e.preventDefault();

      if (authSubmit) {
        authSubmit.textContent = "Account ready";
      }

      setTimeout(closeModal, 600);
    });
  }

  function initResearchSidebar() {
    const sidebarButtons = document.querySelectorAll(".research-sidebar button");
    const refList = document.getElementById("knowledge-references-list");

    if (!sidebarButtons.length || !refList) return;

    sidebarButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        sidebarButtons.forEach((b) => {
          b.classList.toggle("active", b === btn);
        });

        const label = btn.textContent.trim().toLowerCase();

        if (label.includes("new research")) {
          if (activeSearchController) {
            activeSearchController.abort();
          }

          activeSearchToken++;
          refList.replaceChildren();

          const fullArticle = document.getElementById("full-wikipedia-article");
          if (fullArticle) fullArticle.replaceChildren();

          const gallery = document.getElementById("related-photos-section");
          if (gallery) gallery.hidden = true;

          [
            "answerTitle",
            "answerText",
            "knowledge-title",
            "knowledge-lead",
            "queryTitle"
          ].forEach((id) => {
            const node = document.getElementById(id);
            if (node) node.textContent = "";
          });

          const searchInput = document.getElementById("innerSearchInput");

          if (searchInput) {
            searchInput.value = "";
            searchInput.focus();
          }

          const url = new URL(window.location.href);
          url.searchParams.delete("q");

          window.history.replaceState({}, "", url);
        } else if (label.includes("saved")) {
          const saved = readSavedResearch();

          refList.replaceChildren();

          if (!saved.length) {
            refList.appendChild(
              createEl("li", {}, ["No saved reports yet. Search a topic first."])
            );
            return;
          }

          saved.forEach((item) => {
            refList.appendChild(
              createEl("li", {}, [
                createEl(
                  "a",
                  {
                    href: `research.html?q=${encodeURIComponent(item.query)}`
                  },
                  [item.title]
                )
              ])
            );
          });
        } else if (label.includes("source")) {
          refList.replaceChildren(
            createEl("li", {}, [
              createEl(
                "a",
                {
                  href: "https://en.wikipedia.org/",
                  target: "_blank",
                  rel: "noopener noreferrer"
                },
                ["Wikipedia"]
              )
            ]),
            createEl("li", {}, [
              createEl(
                "a",
                {
                  href: "https://scholar.google.com/",
                  target: "_blank",
                  rel: "noopener noreferrer"
                },
                ["Google Scholar"]
              )
            ]),
            createEl("li", {}, [
              createEl(
                "a",
                {
                  href: "https://www.britannica.com/",
                  target: "_blank",
                  rel: "noopener noreferrer"
                },
                ["Britannica"]
              )
            ])
          );
        }
      });
    });
  }
  function renderHomepagePreview(query, live) {
    const panel = document.getElementById("searchResults");

    if (!panel || !live) return;

    panel.replaceChildren();
    panel.hidden = false;

    const close = createEl(
      "button",
      {
        type: "button",
        className: "close-results",
        "aria-label": "Close search results"
      },
      ["×"]
    );

    close.addEventListener("click", () => {
      panel.hidden = true;
      document.getElementById("searchInput")?.focus();
    });

    panel.appendChild(close);

    panel.appendChild(createEl("h2", {}, [live.title || query]));

    panel.appendChild(
      createEl("p", {}, [
        live.extract || "No summary is available for this search."
      ])
    );

    const actions = createEl("div", {
      className: "search-preview-actions"
    });

    actions.appendChild(
      createEl(
        "a",
        {
          href: live.url || `search.html?q=${encodeURIComponent(query)}`
        },
        ["Open source"]
      )
    );

    actions.appendChild(
      createEl(
        "a",
        {
          href: `search.html?q=${encodeURIComponent(query)}`
        },
        ["View all results"]
      )
    );

    panel.appendChild(actions);
  }

  function initSearchDelegation() {
    const page = getCurrentPage();

    const innerForm = document.getElementById("innerSearchForm");
    const innerInput = document.getElementById("innerSearchInput");
    const queryTitle = document.getElementById("queryTitle");

    document.addEventListener("click", (event) => {
      const target = event.target.closest("[data-query], .follow-ups button");

      if (!target || !target.dataset.query) return;

      const query = target.dataset.query.trim();
      if (!query) return;

      if (target.tagName === "A") {
        event.preventDefault();
      }

      if (innerForm && innerInput) {
        innerInput.value = query;

        const url = new URL(window.location.href);
        url.searchParams.set("q", query);

        window.history.replaceState({}, "", url);

        if (queryTitle) queryTitle.textContent = query;

        switchSearchTab("Answers");
        performLiveSearch(query);

        return;
      }

      const destination =
        page === "explore.html" ? "knowledge.html" : "search.html";

      window.location.href =
        `${destination}?q=${encodeURIComponent(query)}`;
    });

    const searchForm = document.getElementById("searchForm");
    const searchInput = document.getElementById("searchInput");

    if (searchForm && searchInput) {
      searchForm.addEventListener("submit", (event) => {
        event.preventDefault();

        const query = searchInput.value.trim();

        if (!query) {
          searchInput.focus();
          return;
        }

        const results = document.getElementById("searchResults");

        if (results) {
          results.hidden = false;

          results.replaceChildren(
            createEl("p", {}, [`Searching for “${query}”…`])
          );

          const currentToken = activeSearchToken + 1;

          performLiveSearch(query).then((live) => {
            if (live && activeSearchToken === currentToken) {
              renderHomepagePreview(query, live);
            }
          });
        } else {
          window.location.href =
            `search.html?q=${encodeURIComponent(query)}`;
        }
      });
    }

    document.querySelector(".close-results")?.addEventListener("click", () => {
      const results = document.getElementById("searchResults");

      if (results) results.hidden = true;

      searchInput?.focus();
    });

    if (innerForm && innerInput) {
      innerForm.addEventListener("submit", (event) => {
        event.preventDefault();

        const query = innerInput.value.trim();

        if (!query) {
          innerInput.focus();
          return;
        }

        const url = new URL(window.location.href);
        url.searchParams.set("q", query);

        window.history.replaceState({}, "", url);

        if (queryTitle) queryTitle.textContent = query;

        switchSearchTab("Answers");
        performLiveSearch(query);
      });

      const initialQuery =
        new URLSearchParams(window.location.search).get("q");

      if (initialQuery) {
        innerInput.value = initialQuery;

        if (queryTitle) queryTitle.textContent = initialQuery;

        performLiveSearch(initialQuery);
      } else if (page === "knowledge.html") {
        performLiveSearch("Artificial intelligence");
      }
    }
  }


  document.addEventListener("DOMContentLoaded", () => {
    initNavigationAndMenus();
    initAuthModal();
    initTabsAndChat();
    initResearchSidebar();
    initSearchDelegation();
  });

})();