import { load } from 'cheerio';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS, USER_AGENT } from '../config.js';
import { type EngineEvent, eventSchema } from '../schemas.js';
import { warsawLocalIso } from '../time.js';

const LISTING_URL = 'https://www.biblioteka.sosnowiec.pl/aktualnosci/filie-biblioteczne';
const ADDRESS_PATTERN = /(?:(?:przystank\w*\s+otwartej\s+kultury|\bpok(?:\s+kazimierz)?\b).{0,150}(?:g[łl]ówn(?:a|ej|e)|glown(?:a|ej|e))\s*19|(?:g[łl]ówn(?:a|ej|e)|glown(?:a|ej|e))\s*19.{0,150}(?:przystank\w*\s+otwartej\s+kultury|\bpok(?:\s+kazimierz)?\b))/i;
const TIME_PATTERN = /(?:godz(?:ina|iny)?\.?\s*)?(\d{1,2})[.:](\d{2})(?:\s*(?:-|–|—|do)\s*(\d{1,2})[.:](\d{2}))?/gi;
const monthIndexes: Record<string, number> = {
  stycznia: 0,
  lutego: 1,
  marca: 2,
  kwietnia: 3,
  maja: 4,
  czerwca: 5,
  lipca: 6,
  sierpnia: 7,
  września: 8,
  października: 9,
  listopada: 10,
  grudnia: 11,
};
type EventCategory = 'culture' | 'sport' | 'family' | 'community' | 'other';

function categorizeEvent(value: string): EventCategory {
  const text = value.toLocaleLowerCase('pl-PL').normalize('NFKD').replace(/\p{Diacritic}/gu, '');
  if (/sport|bieg|mecz|pilk|fitness|zawod|turniej|trening/.test(text)) return 'sport';
  if (/rodzin|dziec|maluch|mikolaj|pacynk|animacj|dla dzieci/.test(text)) return 'family';
  if (/spotkan|sasiad|mieszkanc|festyn|piknik|senior/.test(text)) return 'community';
  if (/koncert|warsztat|kultur|teatr|muzyk|wystaw|spektakl|kino|recz|ceramik/.test(text)) return 'culture';
  return 'other';
}
const articleLinkSchema = z.object({ href: z.string().url(), title: z.string().min(1) });

type ArticleLink = z.infer<typeof articleLinkSchema>;
type DateCandidate = { day: number; month: number; year?: number; index: number };
type TimeCandidate = { hour: number; minute: number; endHour?: number; endMinute?: number; index: number };

function normalizeText(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

function slug(value: string) {
  return value
    .toLocaleLowerCase('pl-PL')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function parseDateCandidates(text: string): DateCandidate[] {
  const dates: DateCandidate[] = [];
  const numericDate = /\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g;
  for (const match of text.matchAll(numericDate)) {
    dates.push({
      day: Number(match[1]),
      month: Number(match[2]) - 1,
      year: Number(match[3]),
      index: match.index ?? 0,
    });
  }

  const writtenDate = new RegExp(
    `\\b(\\d{1,2})\\.?\\s+(${Object.keys(monthIndexes).join('|')})(?:\\s+(20\\d{2}))?\\b`,
    'giu',
  );
  for (const match of text.matchAll(writtenDate)) {
    dates.push({
      day: Number(match[1]),
      month: monthIndexes[match[2].toLocaleLowerCase('pl-PL')],
      ...(match[3] ? { year: Number(match[3]) } : {}),
      index: match.index ?? 0,
    });
  }

  return dates
    .filter(({ day, month, year }) => {
      if (month < 0 || month > 11 || day < 1 || day > 31) return false;
      if (!year) return true;
      const date = new Date(Date.UTC(year, month, day));
      return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day;
    })
    .sort((a, b) => a.index - b.index);
}

function parseTimeCandidates(text: string): TimeCandidate[] {
  const times: TimeCandidate[] = [];
  for (const match of text.matchAll(new RegExp(TIME_PATTERN.source, TIME_PATTERN.flags))) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const endHour = match[3] ? Number(match[3]) : undefined;
    const endMinute = match[4] ? Number(match[4]) : undefined;
    if (hour > 23 || minute > 59 || (endHour !== undefined && endHour > 23) || (endMinute !== undefined && endMinute > 59)) continue;
    times.push({ hour, minute, ...(endHour !== undefined ? { endHour, endMinute } : {}), index: match.index ?? 0 });
  }
  return times;
}

function getPublicationYear($: ReturnType<typeof load>, fallback: number) {
  const publishedText = $('#tresc').text();
  const abbreviationPattern = /\b\d{1,2}\s+(sty|lut|mar|kwi|maj|cze|lip|sie|wrz|paź|paz|lis|gru)\s+(20\d{2})\b/i;
  const match = publishedText.match(abbreviationPattern);
  return match ? Number(match[2]) : fallback;
}

function getArticleContent($: ReturnType<typeof load>) {
  const heading = $('h1').first();
  if (!heading.length) return null;

  const body = heading
    .parents()
    .filter((_, element) => $(element).find('p').length > 0)
    .first();
  if (!body.length) return null;

  const paragraphs = body
    .find('p, li')
    .toArray()
    .map((element) => normalizeText($(element).text()))
    .filter(Boolean);
  const text = paragraphs.join('\n\n') || normalizeText(body.text());
  return { heading, body, text };
}

function parseArticle(html: string, url: string, retrievedAt: string): EngineEvent | undefined {
  const $ = load(html);
  const article = getArticleContent($);
  if (!article || !ADDRESS_PATTERN.test(article.text)) return undefined;

  const title = normalizeText(article.heading.text()).replace(/\s*\[\d{1,2}(?:[-–]\d{1,2})?\.\d{1,2}(?:\.20\d{2})?\]\s*$/, '');
  if (!title) return undefined;

  const dates = parseDateCandidates(article.text);
  const times = parseTimeCandidates(article.text);
  if (!dates.length || !times.length) return undefined;
  const dateWithNearbyTime = dates.find((date) => times.some((time) => Math.abs(time.index - date.index) <= 240));
  const date = dateWithNearbyTime ?? dates[0];
  const time = [...times].sort((a, b) => Math.abs(a.index - date.index) - Math.abs(b.index - date.index))[0];
  const year = date.year ?? getPublicationYear($, new Date(retrievedAt).getUTCFullYear());
  const startsAt = warsawLocalIso(year, date.month, date.day, time.hour, time.minute);
  if (Date.parse(startsAt) < Date.parse(retrievedAt)) return undefined;

  const endsAt = time.endHour === undefined
    ? undefined
    : warsawLocalIso(year, date.month, date.day, time.endHour, time.endMinute ?? 0);
  if (endsAt && Date.parse(endsAt) < Date.parse(startsAt)) return undefined;

  const description = article.text.slice(0, 5_000) || undefined;
  const imageValue = article.body.find('img').first().attr('src')
    ?? article.body.find('img').first().attr('data-src')
    ?? article.body.find('img').first().attr('data-original');
  const imageUrl = imageValue ? new URL(imageValue, LISTING_URL).toString() : undefined;
  const registration = article.body.find('a[href]').toArray().find((element) =>
    /zapis|rejestr|bilet/i.test(`${$(element).text()} ${$(element).attr('href') ?? ''}`),
  );
  const registrationHref = registration ? $(registration).attr('href') : undefined;
  const registrationUrl = registrationHref ? new URL(registrationHref, LISTING_URL).toString() : undefined;
  const freeAdmission = /wstęp\s+(?:wolny|bezpłatny)/i.test(article.text);
  const priceMatch = article.text.match(/(?:koszt|cena)\s*(?:wynosi|:)?\s*([^.!?\n]{1,100}(?:zł|PLN)[^.!?\n]{0,30})/i);
  const price = freeAdmission ? 'Wstęp wolny' : priceMatch?.[1].trim();
  const status = /odwołan\w*|anulowan\w*/i.test(article.text)
    ? 'cancelled'
    : /przełożon\w*|zmiana terminu/i.test(article.text)
      ? 'postponed'
      : 'scheduled';
  const articleId = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? slug(title);
  const event: EngineEvent = {
    id: `biblioteka-pok-${articleId}-${startsAt.slice(0, 10)}`,
    title,
    startsAt,
    ...(endsAt ? { endsAt } : {}),
    venue: 'Przystanek Otwartej Kultury Kazimierz, ul. Główna 19, Sosnowiec',
    description,
    ...(imageUrl ? { imageUrl } : {}),
    category: categorizeEvent(`${title} ${article.text}`),
    ...(price ? { price } : {}),
    ...(registrationUrl ? { registrationUrl } : {}),
    status,
    organizer: 'Przystanek Otwartej Kultury Kazimierz',
    sourceUrl: url,
    sourceUrls: [LISTING_URL, url],
    sourceIds: [`biblioteka-pok:${articleId}:${startsAt.slice(0, 10)}`],
    source: {
      name: 'Aktualności filii — Biblioteka Sosnowiec',
      url: LISTING_URL,
      retrievedAt,
    },
    updatedAt: retrievedAt,
    confidence: 0.92,
    locationVerified: true,
    locationBasis: 'explicit',
  };

  const valid = eventSchema.safeParse(event);
  return valid.success ? valid.data : undefined;
}

export function parseBibliotekaPokArticleLinks(html: string): ArticleLink[] {
  const $ = load(html);
  const links = new Map<string, ArticleLink>();
  $('a[href*="/aktualnosci/filie-biblioteczne/"]').each((_, element) => {
    const href = $(element).attr('href');
    if (!href) return;
    const absoluteUrl = new URL(href, LISTING_URL);
    if (absoluteUrl.hostname !== new URL(LISTING_URL).hostname) return;
    if (!/^\/aktualnosci\/filie-biblioteczne\/\d+\/?$/.test(absoluteUrl.pathname)) return;
    const parsed = articleLinkSchema.safeParse({
      href: absoluteUrl.toString(),
      title: normalizeText($(element).text()),
    });
    if (parsed.success) links.set(parsed.data.href, parsed.data);
  });
  return [...links.values()].slice(0, 40);
}

async function fetchHtml(
  url: string,
  fetcher: typeof fetch,
  timeoutMs: number,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, {
      headers: { accept: 'text/html', 'user-agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Biblioteka Sosnowiec HTTP ${response.status}`);
    const html = await response.text();
    if (html.length > 4_000_000) throw new Error('Biblioteka Sosnowiec page exceeded size limit');
    return html;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBibliotekaPokEvents(
  fetcher: typeof fetch = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<EngineEvent[]> {
  const listing = await fetchHtml(LISTING_URL, fetcher, timeoutMs);
  const articleLinks = parseBibliotekaPokArticleLinks(listing);
  if (!articleLinks.length) throw new Error('No article links found on the library branch news page');

  const retrievedAt = new Date().toISOString();
  const events: EngineEvent[] = [];
  let nextIndex = 0;
  let fetchedArticles = 0;
  const worker = async () => {
    while (nextIndex < articleLinks.length) {
      const link = articleLinks[nextIndex++];
      try {
        const html = await fetchHtml(link.href, fetcher, timeoutMs);
        fetchedArticles += 1;
        const event = parseArticle(html, link.href, retrievedAt);
        if (event) events.push(event);
      } catch {
        // A single removed article should not block events from other library posts.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, articleLinks.length) }, worker));
  if (!fetchedArticles) throw new Error('Could not fetch any library branch news articles');
  return events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
