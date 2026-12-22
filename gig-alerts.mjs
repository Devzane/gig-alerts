// Gig alerts: checks gig boards for AI automation work and sends each new gig to Telegram.
// GitHub Actions runs this on a schedule (see .github/workflows/gig-alerts.yml).
// Needs Node 18 or newer. Nothing to install.
//
// Settings live in config.json. Secrets come from environment variables:
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID   (required on GitHub)
//   SKIP_COUNTRIES, SKIP_CURRENCIES        (optional, comma-separated; override config.json)
//   TEST_RUN=true                          (send the 3 newest matching gigs again, without saving)
// Run locally without a token to just print what it would send.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.STATE_FILE || join(here, 'state', 'sent.json');
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const TELEGRAM_API = process.env.TELEGRAM_API || 'https://api.telegram.org';
const ON_GITHUB = process.env.GITHUB_ACTIONS === 'true';
const TEST_RUN = process.env.TEST_RUN === 'true';
// A person clicking "Run workflow" (not the GitHub schedule or the outside timer): check every source right away.
const AUTO_RUN = process.env.AUTO_RUN === 'true';
const MANUAL = !ON_GITHUB || (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' && !AUTO_RUN);
const DRY_RUN = !TOKEN || !CHAT_ID;
const USER_AGENT = 'gig-alerts/1.0 (personal job alerts)';
const now = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const warn = (msg) => console.log(ON_GITHUB ? '::warning::' + msg : 'WARNING: ' + msg);

// ---------- settings ----------
const cfg = JSON.parse(readFileSync(join(here, 'config.json'), 'utf8'));
const list = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
const envList = (name, fallback) => (process.env[name] && process.env[name].trim() ? list(process.env[name]) : list(fallback));
const words = (v) => list(v).map((x) => x.toLowerCase());
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (l) => (l.length ? new RegExp('(?<![a-z0-9])(' + l.map(escRe).join('|') + ')(?![a-z0-9])', 'i') : null);

const KEYWORDS = anyOf(words(cfg.keywords)); // count anywhere in the post
const TITLE_KEYWORDS = anyOf(words(cfg.titleOnlyKeywords)); // general words: count only in the title
const EXCLUDE = anyOf(words(cfg.excludeWords));
const SKIP_COUNTRY = anyOf(envList('SKIP_COUNTRIES', cfg.skipCountries).map((x) => x.toLowerCase()));
const SKIP_CURRENCY = new Set(envList('SKIP_CURRENCIES', cfg.skipCurrencies).map((c) => c.toUpperCase()));
const CURRENCY_TEXT = { INR: /₹|\binr\b|\blakhs?\b|\bcrores?\b|\brs\.?\s?\d/i }; // how a currency shows up in free text
const minFixedUSD = Number(cfg.minBudgetUSD) || 0;
const minHourlyUSD = Number(cfg.minHourlyUSD) || 0;
// Where you can work from. Set MY_COUNTRY (a repository variable) to turn on the location check.
const MY_COUNTRY = (process.env.MY_COUNTRY || cfg.myCountry || '').trim();
const LOCATION_CHECK = !!MY_COUNTRY;
const OPEN_PLACES = anyOf([...words(cfg.openToRegions), MY_COUNTRY.toLowerCase()].filter(Boolean)); // job board location fields
const OPEN_TEXT = anyOf(['africa', 'african', MY_COUNTRY.toLowerCase()].filter(Boolean)); // a post that names your country or region
const TZ_OK = /\b(?:cet|cest|gmt|wat|utc\s?\+\s?[0-2]|europe(?:an)? time ?zones?)\b/i; // time-zone-only listings that fit West Africa
const PLACE_NAMES = 'unitedstates|united states|usa|america|north america|americas|uk|united kingdom|great britain|britain|eu|europe|european union|canada|latam|latin america|australia|new zealand|india|germany|france|spain|poland|portugal|netherlands|brazil|mexico|philippines|singapore|uae|dubai|ireland|italy|sweden|switzerland|japan|apac|asia';
const PLACES = '\\b(?:the )?(?:' + PLACE_NAMES + ')';
// A part of a job title that is only place names or codes, like "(UK)", ", DACH" or "(Remote, IND)"
const PLACE_ONLY = new RegExp('^(?:the )?(?:' + PLACE_NAMES + '|us|ind|esp|deu|ger|fra|gbr|can|aus|bra|mex|dach|nordics|benelux|cee|anz|emea only|na|ca|de|fr|es|nl|pl|pt|br|mx|au|nz|ie|it|se|ch|jp|sg|ph|in|latam only|us only|uk only|eu only)$', 'i');
function titleLimited(title) {
  const t = withPlaces(String(title || '').split(' — ')[0]) // without the company name we add
    .replace(/\b[mfwd]\/[mfwd](?:\/[mfwdx])?\b|\ball genders\b/gi, ''); // "(m/w/d)"
  const segments = [...t.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).concat(t.split(/\s[-–—|·]\s|,\s*/).slice(1));
  return segments.some((seg) => {
    const parts = seg
      .split(/\s*(?:[,/&+]|\band\b|\bor\b)\s*/i)
      .map((p) => p.trim())
      .filter((p) => p && !/^(?:remote|fully remote|hybrid|full[- ]?time|part[- ]?time|contract|freelance|permanent|temporary)$/i.test(p));
    return parts.length > 0 && parts.every((p) => PLACE_ONLY.test(p));
  });
}
const RESTRICTED = new RegExp(
  [
    PLACES + '[-\\s]*(?:only|based only|residents? only|citizens? only)\\b', // "US only", "UK residents only"
    '\\b(?:only|exclusively) (?:open |available )?(?:to|for) (?:candidates|applicants|people|residents|freelancers|those|talent)(?: who are)? (?:in|from|based in|located in|living in|residing in) ' + PLACES + '\\b',
    '\\bmust (?:be|live|reside)(?: physically)?(?: located| based| living| residing)? in ' + PLACES + '\\b',
    '\\b(?:authori[sz]ed|eligible|authori[sz]ation|right|permit(?:ted)?) to work in ' + PLACES + '\\b',
    '\\b(?:residents?|citizens?) of ' + PLACES + '\\b',
    '\\b(?:candidates|applicants|talent) (?:based )?(?:in|from|within) ' + PLACES + '\\b',
    '\\bremote\\s*[(,\\-–—:|]\\s*' + PLACES + '(?:\\s*only)?\\s*[),|]', // "(Remote, US)", "(remote, Poland, part-time)"
    '\\bremote (?:within|in|across|from) ' + PLACES + '\\b', // "remote within the US"
    PLACES + '[- ]based (?:candidates|applicants|employees|hires|talent|professionals|residents|team members|contractors|freelancers|roles?|positions?)\\b', // "US-based candidates"
    '\\b(?:in|from|within) (?:one of )?(?:the )?following (?:\\d+ )?(?:us |unitedstates )?(?:states|countries|locations|regions)\\b', // "we hire in the following 41 states"
    '\\b(?:all )?other unitedstates (?:locations|states|cities)\\b', // US pay zones: "all other U.S. locations"
  ].join('|'),
  'i'
);
const withPlaces = (t) =>
  norm(t)
    .replace(/\bU\.S\.(?:A\.)?|\bU\.S\.A\b|\bUSA\b|\bUS\b/g, 'unitedstates') // "US" but not the word "us"
    .replace(/\b(south|southern|north|northern|east|eastern|central)[\s-]+africa/gi, '$1africa'); // "South Africa" is not all of Africa
const maxAgeMs = (Number(cfg.maxAgeHours) || 72) * 3600e3;
const maxAlerts = Number(cfg.maxAlertsPerRun) || 10;
const firstRunAlerts = Number(cfg.firstRunAlerts) || 5;

// ---------- where to look ----------
// Slower sources are checked once an hour (first 10 minutes of the hour) or every 6 hours, to be polite to those sites.
const nowDate = new Date();
const hourlyDue = MANUAL || nowDate.getUTCMinutes() < 10;
const sixHourlyDue = MANUAL || (nowDate.getUTCMinutes() < 10 && nowDate.getUTCHours() % 6 === 0);
const sources = [
  { source: 'n8n Community · Jobs', type: 'discourse', base: 'https://community.n8n.io', url: 'https://community.n8n.io/c/jobs/13.json' },
  { source: 'Make Community · Hire a Pro', type: 'discourse', base: 'https://community.make.com', url: 'https://community.make.com/c/hire-a-pro/50.json' },
  { source: 'Hacker News · Seeking freelancer', type: 'hn', url: 'https://hn.algolia.com/api/v1/search_by_date?query=%22seeking%20freelancer%22&tags=comment&hitsPerPage=50' },
  ...(hourlyDue
    ? [
        // Help forums: only posts where the person offers to pay are kept
        { source: 'n8n Forum · Paid help', type: 'rss', paidHelp: true, url: 'https://community.n8n.io/c/help-me-build-my-workflow/36.rss' },
        { source: 'n8n Forum · Paid help', type: 'rss', paidHelp: true, url: 'https://community.n8n.io/c/questions/12.rss' },
        { source: 'Make Forum · Paid help', type: 'rss', paidHelp: true, url: 'https://community.make.com/c/questions/66.rss' },
        { source: 'Make Forum · Paid help', type: 'rss', paidHelp: true, url: 'https://community.make.com/c/beginner-questions/65.rss' },
        { source: 'Bubble Forum · Jobs', type: 'discourse', base: 'https://forum.bubble.io', needsKeyword: true, url: 'https://forum.bubble.io/c/jobs-freelance/13.json' },
        { source: 'RemoteOK', type: 'remoteok', url: 'https://remoteok.com/api' },
        { source: 'We Work Remotely', type: 'rss', url: 'https://weworkremotely.com/remote-jobs.rss' },
        // Himalayas can return only jobs open to your country
        ...list(cfg.himalayasSearches).map((q) => ({
          source: 'Himalayas',
          type: 'himalayas',
          url: 'https://himalayas.app/jobs/api/search?sort=recent&limit=20&q=' + encodeURIComponent(q) + (MY_COUNTRY ? '&country=' + encodeURIComponent(MY_COUNTRY) : ''),
        })),
        { source: 'Working Nomads', type: 'workingnomads', url: 'https://www.workingnomads.com/api/exposed_jobs/' },
        { source: 'Dynamite Jobs', type: 'dynamite', url: 'https://dynamitejobs.com/remote-jobs' },
        { source: 'Remote Africa', type: 'remoteafrica', url: 'https://remoteafrica.io/remote-jobs/ng' },
        { source: 'NoDesk', type: 'rss', url: 'https://nodesk.co/remote-jobs/index.xml' },
        { source: 'Jobspresso', type: 'rss', url: 'https://jobspresso.co/feed/?post_type=job_listing' },
        // Hacker News "Who is hiring?" posts that say remote worldwide / global / Africa
        ...['remote worldwide', 'remote global', 'remote africa'].map((q) => ({
          source: 'Hacker News · Who is hiring',
          type: 'hn',
          hiring: true,
          url: 'https://hn.algolia.com/api/v1/search_by_date?tags=comment&hitsPerPage=50&query=' + encodeURIComponent(q),
        })),
      ]
    : []),
  ...(sixHourlyDue
    ? [
        { source: 'Remotive', type: 'remotive', url: 'https://remotive.com/api/remote-jobs?search=automation&limit=50' },
        { source: 'Jobicy', type: 'jobicy', url: 'https://jobicy.com/api/v2/remote-jobs?count=50&tag=automation' },
        { source: 'Jobicy', type: 'jobicy', url: 'https://jobicy.com/api/v2/remote-jobs?count=50&geo=anywhere' },
      ]
    : []),
  ...list(cfg.freelancerSearches).map((q) => ({
    source: 'Freelancer.com',
    type: 'freelancer',
    url: 'https://www.freelancer.com/api/projects/0.1/projects/active/?limit=30&sort_field=time_updated&full_description=true&query=' + encodeURIComponent(q),
  })),
  ...list(cfg.extraRssFeeds).map((u) => ({ source: 'Feed · ' + ((u.match(/^https?:\/\/([^/]+)/i) || [])[1] || 'feed'), type: 'rss', url: u })),
];

// ---------- text helpers ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', bull: '•' };
const decode = (t) =>
  String(t || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
const strip = (h) =>
  decode(String(h || '').replace(/<br\s*\/?>|<\/p>|<\/li>|<p>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
const norm = (t) => String(t || '').replace(/[’‘]/g, "'");
const toTime = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
const htmlSafe = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (t, n) => {
  t = String(t || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};
const money = (min, max, cur, unit) => {
  const f = (x) => Number(x).toLocaleString('en-US');
  if (!(min > 0) && !(max > 0)) return '';
  const range = min > 0 && max > 0 && min !== max ? f(min) + '–' + f(max) : f(max || min);
  return (cur ? cur + ' ' : '') + range + (unit || '');
};

// ---------- is a forum post someone HIRING, or someone offering services? ----------
const FOR_HIRE = /\bfor hire\b|\bhire me\b/i;
const STRONG_HIRE = /\bhiring\b|\blooking to hire\b|\bwant(?:ing)? to hire\b|\bneed to hire\b|\$\s?\d|\bbudget\b|\bfixed[- ]price\b|\/\s?h(?:ou)?r\b|\bper hour\b|\bpaid (?:gig|project|work|task|role|position)\b/i;
const OFFER = /\bopen to (?:work|new projects)\b|\bavailable for\b|\blooking for (?:[\w.]+ ){0,3}(?:projects|work|clients|gigs|opportunities|feedback)\b|\bi (?:can|will|could) (?:help|build|automate|fix)\b|\bi (?:help|build|automate|create|fix|offer|specialize|specialise)\b|\b(?:i'm|i am) (?:an?|your) [\w .\/&+-]{0,40}?(?:specialist|expert|developer|engineer|consultant|freelancer|builder|architect|agency)\b|\bwe (?:help|build|offer|are an?|are your|specialize|specialise)\b|\bmy (?:services|portfolio)\b|\bour (?:services|agency|team)\b|\bapplication for\b|\bwhere can i (?:get|find)\b|\bfree help\b|\bready to (?:provide|help)\b|\bcertified\b|\b(?:silver|gold|platinum) partner\b/i;
const WEAK_HIRE = /\bneed(?:ed|s|ing)?\b|\blooking for\b|\bseeking\b|\bwanted\b|\bhire\b|\bwill pay\b|\bquote\b|\bcontract\b/i;
function isHiringPost(title, text) {
  const t = norm(title);
  const x = norm(text);
  if (FOR_HIRE.test(t)) return false;
  if (STRONG_HIRE.test(t)) return true;
  if (OFFER.test(t) || OFFER.test(x) || FOR_HIRE.test(x)) return false;
  return WEAK_HIRE.test(t) || STRONG_HIRE.test(x) || WEAK_HIRE.test(x);
}

// ---------- read each source's response ----------
function parseFeed(xml) {
  const blocks = String(xml).match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map((b) => {
    const tag = (name) => {
      const m = b.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
      return m ? m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim() : '';
    };
    let link = tag('link');
    if (!link) link = (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
    return {
      title: strip(decode(tag('title'))),
      link: decode(link).trim(),
      text: strip(decode([tag('description'), tag('content:encoded'), tag('content'), tag('summary')].sort((a, b) => b.length - a.length)[0] || '')),
      date: tag('pubDate') || tag('published') || tag('updated') || tag('dc:date'),
      guid: strip(tag('guid') || tag('id')),
      extra: strip(tag('type')),
      // We Work Remotely: <country> lists the allowed countries when there is a limit, otherwise <region> says e.g. "Anywhere in the World"
      location: strip(tag('country')) || strip(tag('region')),
    };
  });
}

function readSource(src, body) {
  const out = [];
  const json = () => JSON.parse(body);
  if (src.type === 'discourse') {
    for (const t of json().topic_list?.topics || []) {
      if (t.pinned || t.archived) continue; // n8n closes every job post to replies, so "closed" is normal
      out.push({ id: src.base + '#' + t.id, title: decode(t.title), text: strip(t.excerpt), url: src.base + '/t/' + t.slug + '/' + t.id, posted: toTime(t.created_at), forum: true, needsKeyword: !!src.needsKeyword });
    }
  } else if (src.type === 'freelancer') {
    for (const p of json().result?.projects || []) {
      const hourly = p.type === 'hourly';
      const top = p.budget?.maximum || p.budget?.minimum;
      const rate = p.currency?.exchange_rate;
      out.push({
        id: 'freelancer#' + p.id,
        title: p.title,
        text: p.description || p.preview_description || '',
        url: 'https://www.freelancer.com/projects/' + p.seo_url,
        posted: toTime(p.time_submitted),
        budget: money(p.budget?.minimum, p.budget?.maximum, p.currency?.code, hourly ? ' per hour' : ' fixed price'),
        currency: p.currency?.code,
        hourly,
        usdTop: top > 0 && rate > 0 ? top * rate : null,
      });
    }
  } else if (src.type === 'hn') {
    for (const h of json().hits || []) {
      const text = strip(h.comment_text);
      if (src.hiring) {
        // only job posts (top-level comments) in the monthly "Who is hiring?" thread
        if (!/^Ask HN: Who is hiring/i.test(h.story_title || '') || h.parent_id !== h.story_id) continue;
      } else if (!/^\s*seeking freelancer/i.test(text)) continue;
      const first = text.split('\n')[0];
      out.push({ id: 'hn#' + h.objectID, title: cut(first, 120), matchText: first, text: text.split('\n').slice(1).join(' '), url: 'https://news.ycombinator.com/item?id=' + h.objectID, posted: toTime(h.created_at_i) });
    }
  } else if (src.type === 'remoteok') {
    for (const j of json()) {
      if (!j || !j.id || !j.position) continue;
      out.push({
        id: 'remoteok#' + j.id,
        title: decode(j.position) + (j.company ? ' — ' + decode(j.company) : ''),
        matchText: [j.position, ...(j.tags || [])].join(' · '),
        text: strip(j.description),
        url: j.url,
        posted: toTime(j.epoch) || toTime(j.date),
        budget: money(j.salary_min, j.salary_max, 'USD', ' per year'),
        location: j.location || '',
        structured: true,
      });
    }
  } else if (src.type === 'rss') {
    for (const it of parseFeed(body)) {
      if (!it.link) continue;
      if (src.paidHelp) {
        out.push({ id: 'rss#' + (it.guid || it.link), title: it.title, text: it.text, url: it.link, posted: toTime(it.date), paidHelp: true });
      } else {
        out.push({ id: 'rss#' + (it.guid || it.link), title: it.title, matchText: it.title, text: it.text, url: it.link, posted: toTime(it.date), budget: it.extra, location: it.location, structured: !!it.location });
      }
    }
  } else if (src.type === 'himalayas') {
    for (const j of json().jobs || []) {
      const url = j.guid || j.applicationLink;
      out.push({
        id: 'himalayas#' + url,
        title: decode(j.title) + (j.companyName ? ' — ' + decode(j.companyName) : ''),
        matchText: j.title,
        text: strip(j.excerpt || j.description),
        url,
        posted: toTime(j.pubDate),
        budget: [j.employmentType, money(j.minSalary, j.maxSalary, j.currency, j.salaryPeriod ? ' per ' + String(j.salaryPeriod).replace(/ly$/, '').replace('annual', 'year') : '')].filter(Boolean).join(' · '),
        location: (j.locationRestrictions || []).length ? j.locationRestrictions.join(', ') : 'Worldwide', // Himalayas: no limits = worldwide
        structured: true,
      });
    }
  } else if (src.type === 'remotive') {
    for (const j of json().jobs || []) {
      out.push({
        id: 'remotive#' + j.id,
        title: decode(j.title) + (j.company_name ? ' — ' + decode(j.company_name) : ''),
        matchText: [j.title, ...(j.tags || [])].join(' · '),
        text: strip(j.description),
        url: j.url,
        posted: toTime(j.publication_date && !/[zZ]|[+-]\d\d:?\d\d$/.test(j.publication_date) ? j.publication_date + 'Z' : j.publication_date),
        budget: [j.job_type && String(j.job_type).replace(/_/g, ' '), j.salary].filter(Boolean).join(' · '),
        location: j.candidate_required_location || '',
        structured: true,
      });
    }
  } else if (src.type === 'jobicy') {
    for (const j of json().jobs || []) {
      out.push({
        id: 'jobicy#' + j.id,
        title: decode(j.jobTitle) + (j.companyName ? ' — ' + decode(j.companyName) : ''),
        matchText: j.jobTitle,
        text: strip(j.jobExcerpt || j.jobDescription),
        url: j.url,
        posted: toTime(j.pubDate),
        budget: money(j.salaryMin, j.salaryMax, j.salaryCurrency, j.salaryPeriod ? ' per ' + String(j.salaryPeriod).replace(/ly$/, '').replace('annual', 'year') : ''),
        location: j.jobGeo || '',
        structured: true,
      });
    }
  } else if (src.type === 'workingnomads') {
    for (const j of json()) {
      if (!j || !j.url || !j.title) continue;
      out.push({
        id: 'workingnomads#' + j.url,
        title: decode(j.title) + (j.company_name ? ' — ' + decode(j.company_name) : ''),
        matchText: [j.title, j.tags, j.category_name].filter(Boolean).join(' · '),
        text: strip(j.description),
        url: j.url,
        posted: toTime(j.pub_date),
        location: j.location || '',
        structured: true,
      });
    }
  } else if (src.type === 'dynamite') {
    // the job list is in the page as window.__PINIA_STATE__
    const m = body.match(/window\.__PINIA_STATE__\s*=\s*("(?:[^"\\]|\\.)*")/);
    if (!m) throw new Error('job list not found on the page');
    const regionName = new Intl.DisplayNames(['en'], { type: 'region' });
    const place = (p) => (/^[A-Z]{2}$/.test(p) ? regionName.of(p) : String(p).replace(/-/g, ' '));
    for (const j of JSON.parse(JSON.parse(m[1])).openJobs?.jobs || []) {
      if (!j || !j.slug || !j.title) continue;
      const company = j.company || {};
      const sal = j.salary || {};
      out.push({
        id: 'dynamite#' + (j.id || j.slug),
        title: decode(j.title) + (company.name ? ' — ' + decode(company.name) : ''),
        matchText: [j.title, ...(j.skills || []).map((x) => (typeof x === 'string' ? x : x?.name?.display || x?.slug || ''))].join(' · '),
        text: '',
        url: 'https://dynamitejobs.com/company/' + encodeURIComponent(company.usernameLow || company.username || '') + '/remote-job/' + encodeURIComponent(j.slug),
        posted: toTime(j.publishedAt),
        budget: [j.type?.name?.display, sal.public ? money(sal.from, sal.to, sal.currency, sal.type ? ' per ' + String(sal.type).replace(/ly$/, '') : '') : ''].filter(Boolean).join(' · '),
        location: (j.locationSlugs || []).map(place).join(', '),
        structured: true,
      });
    }
  } else if (src.type === 'remoteafrica') {
    // a board for African professionals: every job is open to Africa. Its public page shows the latest jobs (no dates).
    const payload = [...body.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)].map((x) => JSON.parse('"' + x[1] + '"')).join('');
    for (const [raw] of payload.matchAll(/\{"slug":"[^"]+","position":"[^"]+"[^{}]*\}/g)) {
      let j;
      try { j = JSON.parse(raw); } catch { continue; }
      out.push({
        id: 'remoteafrica#' + j.slug,
        title: decode(j.position) + (j.companyName ? ' — ' + decode(j.companyName) : ''),
        matchText: [j.position, j.categoryName].filter(Boolean).join(' · '),
        text: j.categoryName ? 'Category: ' + j.categoryName : '',
        url: 'https://remoteafrica.io/jobs/' + encodeURIComponent(j.slug),
        location: 'Africa',
        structured: true,
      });
    }
  }
  return out.map((g) => ({ ...g, source: src.source }));
}

// ---------- filters ----------
// Can you (from MY_COUNTRY) take this role? Job boards give a location field; other posts are read for limits like "US only".
function openToMe(g) {
  if (!LOCATION_CHECK) return true;
  const loc = String(g.location || '').trim();
  if (titleLimited(g.title)) return false; // e.g. "Complaints Specialist, UK", "Support Agent (DACH)"
  if (g.structured && !/^(?:remote|location not stated)?$/i.test(loc)) {
    if (/^anywhere$/i.test(loc)) return true; // Jobicy says just "Anywhere"
    if (OPEN_PLACES && OPEN_PLACES.test(withPlaces(loc))) return true;
    if (/time ?zone/i.test(loc) && TZ_OK.test(loc) && !RESTRICTED.test(withPlaces(loc))) return true;
    return false; // a list of places that doesn't include you
  }
  // No location field: read the post. Allowed unless it limits who can apply ("US only", "must be based in the UK").
  const t = withPlaces(g.title + ' ' + g.text);
  if (OPEN_TEXT && OPEN_TEXT.test(t)) return true;
  return !RESTRICTED.test(t);
}
// Long lists of countries become "Nigeria + 40 more countries" in the alert.
function placeLine(loc) {
  const parts = String(loc || '').split(/\s*,\s*/).filter(Boolean);
  if (parts.length > 4 && MY_COUNTRY) {
    const mine = parts.find((p) => p.toLowerCase().includes(MY_COUNTRY.toLowerCase()));
    if (mine) return `${mine} + ${parts.length - 1} more countries`;
  }
  return cut(loc || 'Location not stated', 90);
}
function clientOk(g) {
  const all = [g.location, g.title, g.text].join(' ');
  if (g.currency && SKIP_CURRENCY.has(g.currency.toUpperCase())) return false;
  for (const cur of SKIP_CURRENCY) if (CURRENCY_TEXT[cur] && CURRENCY_TEXT[cur].test(all)) return false;
  if (SKIP_COUNTRY && SKIP_COUNTRY.test(all)) return false;
  if (g.usdTop != null) {
    if (g.hourly && g.usdTop < minHourlyUSD) return false;
    if (!g.hourly && g.usdTop < minFixedUSD) return false;
  }
  return true;
}
function isGig(g) {
  if (!g.url || !g.title) return false;
  if (g.posted && now - g.posted > maxAgeMs) return false;
  const all = g.title + ' ' + g.text;
  if (EXCLUDE && EXCLUDE.test(g.matchText || all)) return false;
  if (!clientOk(g)) return false;
  if (!openToMe(g)) return false;
  if (g.paidHelp) return OFFERS_TO_PAY.test(norm(g.title + ' ' + g.text)); // help forums: only people offering to pay
  if (g.forum && !isHiringPost(g.title, g.text)) return false;
  if (g.forum && !g.needsKeyword) return true; // the n8n and Make job boards are all automation work
  return matchedWord(g) !== null;
}
// Phrases that show someone on a help forum wants to pay for the work (kept strict to avoid false alarms)
const OFFERS_TO_PAY = /\b(?:willing to pay|happy to pay|ready to pay|will pay|i'll pay|i can pay|we can pay|we'll pay|paid help|paid support|paid consult(?:ation|ing)?|pay (?:someone|somebody|a freelancer|an expert|a developer|for (?:help|this|someone))|hire (?:someone|somebody|a freelancer|an expert|a developer|a dev)|looking to hire|want to hire|need to hire|budget (?:is|of|around|for this)|compensate|compensation for)\b/i;
function matchedWord(g) {
  if (g.paidHelp) return 'offers to pay';
  if (g.forum && !g.needsKeyword) return 'hiring post';
  const m = (KEYWORDS && (g.matchText || g.title + ' ' + g.text).match(KEYWORDS)) || (TITLE_KEYWORDS && (g.matchText || g.title).match(TITLE_KEYWORDS));
  if (m) return m[0].toLowerCase();
  return KEYWORDS || TITLE_KEYWORDS ? null : 'any';
}

// ---------- message ----------
const ago = (t) => {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 60 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
};
function message(g) {
  const lines = ['🔔 <b>New gig</b> · ' + htmlSafe(g.source), '', '<b>' + htmlSafe(cut(g.title, 200)) + '</b>'];
  if (g.budget) lines.push('💰 ' + htmlSafe(g.budget));
  if (g.structured) lines.push('📍 ' + htmlSafe(placeLine(g.location)));
  if (g.text) lines.push('', htmlSafe(cut(g.text, 300)));
  lines.push('');
  if (g.posted) lines.push('🕒 Posted ' + ago(g.posted));
  lines.push('👉 <a href="' + htmlSafe(g.url) + '">Open and apply</a>');
  return lines.join('\n');
}

// ---------- network ----------
async function download(url) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) {
      lastError = e;
      if (attempt === 1) await sleep(3000);
    }
  }
  throw lastError;
}
async function sendTelegram(text) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res;
    try {
      res = await fetch(TELEGRAM_API + '/bot' + TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      // network blip between GitHub and Telegram: wait and try again
      if (attempt === 3) throw new Error('Could not reach Telegram (' + e.message + ')');
      warn('Could not reach Telegram (' + e.message + '), trying again.');
      await sleep(attempt * 5000);
      continue;
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.ok) return;
    if (res.status === 429 && body.parameters?.retry_after) {
      await sleep((body.parameters.retry_after + 1) * 1000);
      continue;
    }
    throw new Error('Telegram refused the message: ' + (body.description || 'HTTP ' + res.status));
  }
  throw new Error('Telegram kept asking to slow down');
}

// ---------- memory of what was already sent ----------
function loadState() {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return { ready: !!s.ready, sent: s.sent || {} };
  } catch {
    return { ready: false, sent: {} };
  }
}
function saveState(s) {
  const sent = Object.fromEntries(Object.entries(s.sent).sort(([a], [b]) => a.localeCompare(b)));
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ ready: s.ready, sent }, null, 1) + '\n');
}

// ---------- run ----------
async function main() {
  if (DRY_RUN && ON_GITHUB) {
    const help = 'Add the TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID secrets (Settings → Secrets and variables → Actions).';
    if (MANUAL) throw new Error(help);
    warn('Skipped: ' + help); // scheduled runs wait quietly until the secrets exist, instead of emailing a failure every 10 minutes
    return;
  }

  const kind = MANUAL ? 'Manual run' : AUTO_RUN ? 'Timer run' : 'GitHub schedule run';
  console.log(`${kind}: checking ${sources.length} sources${MANUAL || hourlyDue ? '' : ' (hourly sources wait for the next hour)'}.`);
  const found = [];
  let failed = 0;
  for (const src of sources) {
    try {
      const items = readSource(src, await download(src.url));
      found.push(...items);
      console.log(`${src.source}: ${items.length} posts`);
    } catch (e) {
      failed++;
      warn(`${src.source} could not be read (${e.message}). The other sources still ran.`);
    }
    await sleep(300);
  }
  if (failed === sources.length) throw new Error('Every source failed. Check the internet connection or whether the sites changed.');

  const unique = new Map();
  for (const g of found) if (!unique.has(g.id)) unique.set(g.id, g);
  const gigs = [...unique.values()].filter(isGig).sort((a, b) => (b.posted || now) - (a.posted || now));
  console.log(`${gigs.length} gigs match your filters (last ${cfg.maxAgeHours || 72} hours):`);
  for (const g of gigs) console.log(`  - [${matchedWord(g)}] ${g.source}: ${cut(g.title, 90)}`);

  const state = loadState();
  for (const [id, t] of Object.entries(state.sent)) if (now - t > 30 * 86400e3) delete state.sent[id];
  const fresh = gigs.filter((g) => !state.sent[g.id]);

  let toSend;
  if (TEST_RUN) toSend = gigs.slice(0, 3);
  else if (!state.ready) toSend = fresh.slice(0, firstRunAlerts); // first run: only the newest few, no flood of old posts
  else toSend = fresh.slice(0, maxAlerts); // anything over the limit goes out on the next run
  console.log(TEST_RUN ? `Test run: sending ${toSend.length} gigs.` : `${fresh.length} are new; sending ${toSend.length}.`);

  let sendError = null;
  for (const g of toSend) {
    if (DRY_RUN) {
      console.log('\n----- would send -----\n' + message(g));
    } else {
      try {
        await sendTelegram(message(g));
      } catch (e) {
        sendError = e;
        break;
      }
      await sleep(1100);
    }
    if (!TEST_RUN) state.sent[g.id] = now;
  }

  if (!TEST_RUN && !DRY_RUN) {
    if (!state.ready && !sendError) {
      for (const g of fresh) state.sent[g.id] = state.sent[g.id] || now; // older posts from the first run are skipped, not sent later
      state.ready = true;
    }
    saveState(state);
  }
  if (sendError) throw sendError;
}

main().catch((e) => {
  console.error('ERROR: ' + e.message);
  process.exit(1);
});
