// Only public PostHog project tokens belong in the browser bundle.
const site = "https://blood.designxdevelop.com";
type Source = "example" | "manual" | "picker";
type Event =
  | { name: "$pageview" }
  | { name: "blood_test_started"; source: Source }
  | { name: "blood_test_completed"; source: Source; result: "zero" | "mixed" | "pure"; ms: number }
  | { name: "blood_test_failed"; source: Source; status: number; ms: number };

declare global {
  interface Window { captureBlood?: (event: Event) => void }
}

export function tracker(token: string, region: string, send = fetch, verification = false) {
  if (!/^phc_[a-zA-Z0-9_-]+$/.test(token) || !["us", "eu"].includes(region)) return;
  const visit = crypto.randomUUID();
  return (event: Event) => {
    const properties = {
      app: "percent-blood",
      verification,
      $current_url: site + "/", $host: "blood.designxdevelop.com", $pathname: "/",
      $process_person_profile: false, $geoip_disable: true,
      ...(event.name !== "$pageview" && { source: event.source }),
      ...(event.name === "blood_test_completed" && { result: event.result }),
      ...(event.name === "blood_test_failed" && { status: event.status }),
      ...("ms" in event && { duration_ms: Math.round(event.ms) }),
    };
    // No cookies, URL parameters, referrers, repository data or session replay.
    void send(`https://${region}.i.posthog.com/i/v0/e/`, {
      method: "POST", keepalive: true, credentials: "omit", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: token, distinct_id: visit, event: event.name, properties }),
    }).catch(() => {});
  };
}

if (typeof window !== "undefined" && location.origin === site &&
    navigator.doNotTrack !== "1" && !("globalPrivacyControl" in navigator && navigator.globalPrivacyControl)) {
  window.captureBlood = tracker(process.env.PUBLIC_POSTHOG_TOKEN ?? "", process.env.PUBLIC_POSTHOG_REGION ?? "us", fetch, location.hash === "#qa");
  window.captureBlood?.({name: "$pageview"});
}
