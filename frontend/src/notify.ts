import { notify as rawNotify, type NotificationsOptions } from "@kyvg/vue3-notification";

/**
 * Negative duration means "never auto-hide" (the notification stays until the
 * user clicks it). Errors use this so a failed sync, download or import is
 * never missed.
 */
export const STICKY_DURATION = -1;

/**
 * App-wide notification helper.
 *
 * Errors are **sticky** (stay on screen until dismissed) and de-duplicated, so
 * failures cannot be missed. Everything else keeps the default auto-hide
 * behaviour. Import this instead of `@kyvg/vue3-notification` directly.
 */
export function notify(options: NotificationsOptions | string): void {
    const opts: NotificationsOptions = typeof options === "string" ? { text: options } : { ...options };

    if (opts.type === "error") {
        rawNotify({
            duration: STICKY_DURATION,
            closeOnClick: true,
            ignoreDuplicates: true,
            ...opts,
        });
        return;
    }

    rawNotify(opts);
}

/** Show a sticky error notification. */
export function notifyError(text: string, title?: string): void {
    notify({ text, title, type: "error" });
}

/** Show an auto-hiding success notification. */
export function notifySuccess(text: string): void {
    notify({ text, type: "success" });
}
