/**
 * Known crawler user agents, refused on the public diary routes (og-lab-fe
 * decisions «No indexing and no AI crawlers», 2026-12-06, and diaries v1,
 * reading 11). The named agents are the AI crawlers og-lab-fe's `robots.txt`
 * names one by one, plus the search engines, archivers, SEO tools and link
 * previewers that announce themselves; any agent that calls itself a bot,
 * crawler or spider is refused too. Only crawlers that announce themselves
 * are stopped: the per-IP limit is for the rest.
 */
const NAMED_AGENTS: readonly string[] = [
  'gptbot',
  'chatgpt-user',
  'oai-searchbot',
  'claudebot',
  'claude-user',
  'claude-searchbot',
  'claude-web',
  'anthropic-ai',
  'google-extended',
  'googleother',
  'applebot',
  'ccbot',
  'perplexitybot',
  'perplexity-user',
  'bytespider',
  'amazonbot',
  'meta-externalagent',
  'meta-externalfetcher',
  'facebookbot',
  'facebookexternalhit',
  'cohere-ai',
  'cohere-training-data-crawler',
  'mistralai-user',
  'duckassistbot',
  'youbot',
  'diffbot',
  'omgilibot',
  'timpibot',
  'imagesiftbot',
  'ai2bot',
  'pangubot',
  'kangaroo bot',
  'googlebot',
  'bingbot',
  'bingpreview',
  'slurp',
  'duckduckbot',
  'baiduspider',
  'yandex',
  'sogou',
  'exabot',
  'ia_archiver',
  'archive.org_bot',
  'semrushbot',
  'ahrefsbot',
  'mj12bot',
  'dotbot',
  'petalbot',
  'seznambot',
  'twitterbot',
  'linkedinbot',
  'slackbot',
  'discordbot',
  'telegrambot',
  'whatsapp',
  'skypeuripreview',
  'embedly',
  'pinterest',
  'redditbot',
  'headlesschrome',
];

/** Any agent that names itself a bot, crawler or spider. */
const SELF_DECLARED = /(bot|crawl|spider|scrape)/i;

/** Whether a `User-Agent` is a known crawler's. An absent one is not refused here. */
export function isKnownCrawler(userAgent: string | undefined): boolean {
  if (userAgent === undefined) {
    return false;
  }

  const agent: string = userAgent.toLowerCase();

  return SELF_DECLARED.test(agent) || NAMED_AGENTS.some((name) => agent.includes(name));
}
