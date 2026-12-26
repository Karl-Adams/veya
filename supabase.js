const SUPABASE_URL = "https://tceasjrqktijrlkjsdto.supabase.co";
const SUPABASE_KEY = "sb_publishable_FSuN4v7FQNYbd4bOX6bX1w_rqjfbcFa";
const { createClient } = window.supabase;
console.log("VEYA Supabase initialized successfully.");
async function getCurrentUser() {
    const { data, error } = await supabaseClient.auth.getUser();

    if (error) {
        console.error("Authentication error:", error.message);
        return null;
    }

    return data.user;
}
async function signUpUser(email, password) {
    const { data, error } = await supabaseClient.auth.signUp({
        email: email,
        password: password
    });

    if (error) {
        throw error;
    }

    return data;
}
async function signInUser(email, password) {
    const { data, error } = await supabaseClient.auth.signInWithPassword({
        email: email,
        password: password
    });

    if (error) {
        throw error;
    }

    return data;
}
async function signOutUser() {
    const { error } = await supabaseClient.auth.signOut();

    if (error) {
        throw error;
    }
}
async function resetUserPassword(email) {
    const { data, error } = await supabaseClient.auth.resetPasswordForEmail(email);

    if (error) {
        throw error;
    }

    return data;
}
supabaseClient.auth.onAuthStateChange((event, session) => {
    console.log("VEYA authentication event:", event);

    if (session) {
        console.log("User signed in:", session.user.email);
    } else {
        console.log("No active user session.");
    }
});

async function signInWithGoogle() {
    const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: "google",
        options: {
            redirectTo: window.location.origin + "/index.html"
        }
    });

    if (error) {
        alert(error.message);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    const googleButton = document.getElementById("googleSignIn");

    if (googleButton) {
        googleButton.addEventListener("click", signInWithGoogle);
    }
});
const supabaseClient = window.supabase.createClient(
    "https://tceasjrqktijrlkjsdto.supabase.co",
    "YOUR_PUBLISHABLE_KEY"
);