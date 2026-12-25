import { match, type Watched } from "../vendors/matching.js";

export type Verdict = "incident" | "possible" | "mention";
export interface Judgement {
  verdict: Verdict;
  reason: string;
}
export interface Story {
  title: string;
  summary: string;
  /** The breached site, from a breach list. */
  domain: string | null;
}

const INCIDENT =
  /\b(breach(es|ed)?|hack(s|ed|ers?)?|ransomware|leak(s|ed)?|exposed|compromised?|stolen|unauthori[sz]ed access|cyber ?attack(s|ed)?|data incident|security incident|extortion|intrusion|exfiltrat\w*)\b/i;

/** Without a model: what the words say. A breach list naming the vendor's own domain is a confirmed incident. */
export function judgeByRules(story: Story, vendor: Watched, on: "domain" | "name"): Judgement {
  if (story.domain !== null)
    return on === "domain"
      ? { verdict: "incident", reason: `A breach list names ${story.domain}, one of the vendor's domains.` }
      : { verdict: "possible", reason: "A breach list names a company with this name, but not one of the vendor's domains." };
  const inTitle = match({ title: story.title, summary: "", domain: null }, [vendor]).length > 0;
  if (INCIDENT.test(story.title) && inTitle)
    return { verdict: "incident", reason: "The headline names the vendor and a security incident." };
  if (INCIDENT.test(`${story.title} ${story.summary}`))
    return { verdict: "possible", reason: "The story names the vendor and a security incident, but maybe not at the vendor." };
  return { verdict: "mention", reason: "The vendor is named, but no security incident is." };
}
