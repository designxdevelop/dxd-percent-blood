import { expect, test } from "bun:test";
import { tracker } from "./analytics";

test("unconfigured or non-public analytics is disabled", () => {
  expect(tracker("", "us")).toBeUndefined();
  expect(tracker("invalid", "us")).toBeUndefined();
  expect(tracker("phc_test", "other")).toBeUndefined();
});

test("anonymous captures share a page ID and exclude repository data", () => {
  const sent: { url: string; init: RequestInit }[] = [];
  const capture = tracker("phc_test", "eu", ((url, init = {}) => {
    sent.push({url: String(url), init});
    return Promise.resolve(new Response());
  }) as typeof fetch)!;
  capture({name: "$pageview"});
  const sample = {name: "blood_test_completed", result: "mixed", source: "manual",
    ms: 102.6, repo: "private/example", branch: "dev"} as const;
  capture(sample);
  expect(sent.length).toBe(2);
  expect(sent[0].url).toBe("https://eu.i.posthog.com/i/v0/e/");
  expect(sent[0].init.credentials).toBe("omit");
  expect(sent[0].init.referrerPolicy).toBe("no-referrer");
  const [view, event] = sent.map(r => JSON.parse(String(r.init.body)));
  expect(view.distinct_id).toBeTruthy();
  expect(view.distinct_id).toBe(event.distinct_id);
  expect(event.event).toBe("blood_test_completed");
  expect(event.properties).toMatchObject({duration_ms: 103, result: "mixed", source: "manual",
    $geoip_disable: true, $process_person_profile: false});
  expect(event.properties).not.toHaveProperty("branch");
  expect(JSON.stringify(event)).not.toContain("private/example");
});
