"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

/**
 * Allow or Cancel. The auth client's OAuth plugin attaches the page's signed
 * query (the assistant's request); Better Auth answers with the assistant's
 * redirect URL, with a one-time code on Allow or an "access_denied" error on
 * Cancel, and the client follows it.
 *
 * Day 34: an app's redirect (`io.github.sakifazwad.meetready:/…`) can't always
 * be followed from script. Chrome on Android only hands a page to another app
 * after a tap, and by the time the answer arrives the tap is spent, so the
 * phone stayed on "Connecting…". For any non-web address the page also shows a
 * link: tapping it is a fresh tap, and the app opens.
 */
export function ConsentButtons({ clientName }: { clientName: string }) {
  const [pending, setPending] = useState<"allow" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [appUrl, setAppUrl] = useState<string | null>(null);

  async function answer(accept: boolean) {
    setPending(accept ? "allow" : "cancel");
    setError(null);
    const { data, error } = await authClient.oauth2.consent({ accept });
    if (error) {
      setError("This request has expired or isn't valid. Start again from your assistant.");
      setPending(null);
      return;
    }
    // On success the browser is already on its way to the assistant, unless
    // the address is an app's (above).
    const url = (data as { url?: unknown } | null)?.url;
    if (typeof url === "string" && isAppAddress(url)) setAppUrl(url);
  }

  if (appUrl) {
    return (
      <div className="flex flex-col gap-3">
        <Button asChild>
          <a href={appUrl}>Open the MeetReady app</a>
        </Button>
        <p className="text-muted-foreground text-sm">
          If the app didn&apos;t open by itself, tap the button. You can close this page afterwards.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={pending !== null} onClick={() => answer(false)}>
          {pending === "cancel" ? "Cancelling…" : "Cancel"}
        </Button>
        <Button type="button" disabled={pending !== null} onClick={() => answer(true)}>
          {pending === "allow" ? "Connecting…" : `Allow ${clientName}`}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </div>
  );
}

/** Not http(s): an app's own scheme, which the browser hands to the app. */
function isAppAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol !== "http:" && protocol !== "https:";
  } catch {
    return false;
  }
}
