import { createAuthClient } from "better-auth/vue";
import { baseURL } from "./app.ts";

export const authClient = createAuthClient({
    baseURL: baseURL,
});

export async function isLoggedIn() {
    // login disabled: there is always an implicit local user
    return true;
}
