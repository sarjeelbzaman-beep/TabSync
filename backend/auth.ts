import { betterAuth } from "better-auth";
import { db, hasUser } from "./db.ts";
import * as fs from "@std/fs";
import { randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";
import { devOriginList } from "./util.ts";
import { createAuthMiddleware } from "better-auth/api";
import * as path from "@std/path";
import { dataDir } from "./util.ts";
import { Context } from "@hono/hono";

const configJSONPath = path.join(dataDir, "config.json");

export const auth = betterAuth({
    database: db,
    secret: await getSecretKey(),
    // Keep the local single-user session effectively permanent so you are not
    // logged out after the default 7 days. Cookies are capped at 400 days by
    // the browser spec, so we set the max (~399 days) and let updateAge refresh
    // the session (extending the expiry + re-issuing the cookie) once per day
    // of activity. As long as you use the app within 399 days, it never lapses.
    session: {
        expiresIn: 399 * 24 * 60 * 60, // 399 days (seconds) - under the 400-day cookie cap
        updateAge: 24 * 60 * 60, // refresh + re-issue the session once per day
    },
    // Hono take care of this
    trustedOrigins: ["*"],
    emailAndPassword: {
        enabled: true,
        disableSignUp: isDisableSignUp(),
    },
    hooks: {
        after: createAuthMiddleware(async (ctx) => {
            if (ctx.path.startsWith("/sign-up")) {
                const newSession = ctx.context.newSession;
                if (newSession) {
                    console.log("First user created: " + newSession.user.email);
                    console.log("Disable sign up after first user created");
                    disableSignUp();
                }
            }
        }),
    },
});

async function getSecretKey() {
    // Read AUTH_SECRET
    let secret = Deno.env.get("AUTH_SECRET");

    if (secret) {
        return secret;
    }

    // Read config.json
    if (await fs.exists(configJSONPath)) {
        const configText = await Deno.readTextFile(configJSONPath);
        const config = JSON.parse(configText);
        if (config.authSecret) {
            return config.authSecret;
        }
    }

    // Generate a random secret
    secret = await generateRandomSecret();

    // Save to config.json
    let config = {
        authSecret: secret,
    };
    await Deno.writeTextFile(configJSONPath, JSON.stringify(config, null, 4));

    return secret;
}

export function isFinishSetup() {
    return hasUser();
}

export function isDisableSignUp() {
    return hasUser();
}

export function disableSignUp() {
    auth.options.emailAndPassword.disableSignUp = true;
}

export async function checkLogin(_c: Context) {
    // login disabled: always allowed
}

export async function isLoggedIn(_c: Context) {
    return true;
}

export interface LocalSession {
    user: { id: string };
}

/**
 * Get current session.
 *
 * Login is disabled in this build: there is a single implicit local user, so
 * this always succeeds and returns a stable fake session. Callers that persist
 * per-user data (e.g. settings) key off `user.id`.
 */
export async function getCurrentSession(_c: Context): Promise<LocalSession> {
    return { user: { id: "local-user" } };
}

async function generateRandomSecret() {
    return Buffer.from(randomBytes(54)).toString("hex");
}
