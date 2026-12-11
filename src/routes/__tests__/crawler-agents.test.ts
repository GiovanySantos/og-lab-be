import { isKnownCrawler } from '../crawler-agents.js';

describe('isKnownCrawler', () => {
  it.each([
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36',
    'Claude-User/1.0',
    'WhatsApp/2.23.20.0',
    'SomeCrawler/0.1',
    'web-scraper 3.0',
  ])('refuses %s', (agent) => {
    expect(isKnownCrawler(agent)).toBe(true);
  });

  it.each([
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    '',
  ])('lets a browser through: %p', (agent) => {
    expect(isKnownCrawler(agent)).toBe(false);
  });

  it('does not refuse an absent User-Agent', () => {
    expect(isKnownCrawler(undefined)).toBe(false);
  });
});
