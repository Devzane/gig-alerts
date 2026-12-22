# Gig alerts

> **Stop checking job boards by hand.** Gig alerts watches 14+ sources for paid n8n, Make and AI automation work and sends matches to your Telegram, checked every 10 minutes. Runs free on GitHub Actions.
>
> **Estimated time saved:** about 1 hour a day (14 sites × 2 checks × ~2 min). Live since 18 Dec 2026.


Free AI automation gig alerts on Telegram, run by GitHub Actions. You don't need a server, a credit card or a computer that stays on.

Every 10 minutes GitHub runs `gig-alerts.mjs`, which checks:

| Source | What you get | How often |
|---|---|---|
| n8n Community → Jobs | People hiring n8n / AI automation builders | Every 10 min |
| Make Community → Hire a Pro | People hiring Make.com builders | Every 10 min |
| Freelancer.com | New projects for your search words | Every 10 min |
| Hacker News | "SEEKING FREELANCER" posts that match your keywords | Every 10 min |
| n8n and Make help forums | Questions where the person offers to pay ("willing to pay", "looking to hire"…) | Every hour |
| Bubble Forum → Jobs | Hiring posts that mention your keywords | Every hour |
| Himalayas | Remote jobs for your search words that are open to your country (`MY_COUNTRY`), newest first | Every hour |
| RemoteOK, We Work Remotely, Working Nomads, Dynamite Jobs | Remote jobs whose title matches your keywords | Every hour |
| Remote Africa | The latest jobs on its public Nigeria page (all open to Africa) | Every hour |
| NoDesk, Jobspresso | Remote jobs whose title matches your keywords | Every hour |
| Hacker News → Who is hiring? | Monthly-thread job posts that say remote worldwide, global or Africa | Every hour |
| Remotive | Remote jobs whose title matches your keywords | Every 6 hours |
| Jobicy | Remote automation jobs, plus "Anywhere" jobs, whose title matches your keywords | Every 6 hours |
| Your own feeds | Anything in `extraRssFeeds`, like Google Alerts (see below) | Every 10 min |

It skips "I'm offering my services" posts, commission-only roles, clients in the countries and currencies you choose, and budgets under your minimum. With `MY_COUNTRY` set, it also skips roles you can't apply to from your country, such as "US only" (see [Only roles open to you](#only-roles-open-to-you)). It never sends the same gig twice.

## Setup (about 15 minutes)

### 1. Create your Telegram bot
1. In Telegram, open **@BotFather** and send `/newbot`. Follow the steps.
2. Copy the **token** it gives you (looks like `123456789:AAH...`). Keep it private.
3. Open your new bot and press **Start**. It can't message you until you do this.
4. Find your **chat ID**: in a browser, open `https://api.telegram.org/bot<TOKEN>/getUpdates` with your token in place of `<TOKEN>`. Find `"chat":{"id":` and copy the number after it. If you see `"result":[]`, send your bot "hi" and reload.

### 2. Create the repository
1. Go to **github.com/new**.
2. Name it `gig-alerts`.
3. Choose **Public**. Public repositories get unlimited free GitHub Actions minutes. Your token, chat ID and country filter stay hidden in GitHub's settings (steps 4 and 5), not in the code. If you prefer **Private**, see "Private repository" below.
4. Click **Create repository**.

### 3. Upload the files
1. On the new, empty repository page, click **uploading an existing file**.
2. Drag in **everything inside** this folder, including the `.github` folder: `.github`, `state`, `config.json`, `gig-alerts.mjs`, `README.md`.
3. Click **Commit changes**.

Check that `.github/workflows/gig-alerts.yml` appears in the repository. Some browsers skip folders that start with a dot. If it's missing, click **Add file → Create new file**, type `.github/workflows/gig-alerts.yml` as the name, paste in that file's contents, and commit.

### 4. Add your secrets
In the repository, go to **Settings → Secrets and variables → Actions**. On the **Secrets** tab, click **New repository secret** and add these two:

| Name | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | your bot token |
| `TELEGRAM_CHAT_ID` | your chat ID |

### 5. Add your filters
On the same page, open the **Variables** tab. Click **New repository variable** and add:

| Name | Value | What it does |
|---|---|---|
| `MY_COUNTRY` | your country in English, for example `Nigeria` | Only alert on roles open to applicants in this country |
| `SKIP_COUNTRIES` | `India` | Skip clients in these countries |
| `SKIP_CURRENCIES` | `INR` | Skip gigs paid in these currencies |

They live here rather than in `config.json`, so they aren't shown publicly. Separate several with commas. To turn a filter off, delete its variable.

### 6. Start it
1. Open the **Actions** tab. If GitHub asks, click to enable workflows.
2. Click **Gig alerts** → **Run workflow** → **Run workflow**.
3. Within a minute you should get up to 5 recent gigs on Telegram.

After that it runs by itself, but see step 7 for the 10-minute timing.

**To check that it's working at any time:** use **Run workflow** with the **Test** box ticked. It sends the 3 newest matching gigs again, even ones you already got.

### 7. Make it run every 10 minutes (recommended)
GitHub's own schedule is "best effort". In practice it has only started this workflow every 3–6 hours. A free outside timer fixes that by pressing **Run workflow** for you every 10 minutes through GitHub's API. GitHub's schedule stays on as a backup.

**a. Create a GitHub token that can only start this bot**
1. Open this link. It fills in the name, a 1-year expiry and the one permission needed (Actions: read and write):
   **https://github.com/settings/personal-access-tokens/new?name=gig-alerts+timer&description=Lets+cron-job.org+start+the+gig-alerts+bot&target_name=Devzane&expires_in=366&actions=write**
   (Or go to Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token, and fill in the same.)
2. Under **Repository access**, choose **Only select repositories**, then `gig-alerts`. GitHub can't pre-fill this part. Don't choose "All repositories".
3. Check that **Permissions** shows only **Actions: Read and write** (GitHub adds **Metadata: Read** by itself).
4. Click **Generate token** and copy it (it starts with `github_pat_`). Set yourself a reminder to renew it in a year.

This token can start and manage runs of `gig-alerts`. It can't change your code, read your secrets or touch your other repositories. You can delete it any time on the same settings page.

**b. Set up the timer on cron-job.org (free)**
1. Sign up at **cron-job.org** and click **Create cronjob**.
2. **Title:** `Gig alerts`
3. **URL:** `https://api.github.com/repos/Devzane/gig-alerts/actions/workflows/gig-alerts.yml/dispatches`
4. **Execution schedule:** every 10 minutes.
5. Open the **Advanced** tab. Set **Request method** to **POST** and add these headers:

   | Header | Value |
   |---|---|
   | `Authorization` | `Bearer ` followed by your token |
   | `Accept` | `application/vnd.github+json` |
   | `X-GitHub-Api-Version` | `2022-11-28` |
   | `Content-Type` | `application/json` |

6. **Request body:** `{"ref":"main","inputs":{"auto":"true"}}`
7. Turn on the email notice for failed runs, then save. If you use **Test run**, a working setup answers **204**.

Within 10 minutes, a new run appears on the **Actions** tab, and its log starts with "Timer run". If cron-job.org reports **401**, the token is wrong or expired. If it reports **403** or **404**, check the token's repository and permission choices.

## Change what it looks for

Edit `config.json` on GitHub (open it, then click the pencil icon). Lists are in `[ "quotes", "and", "commas" ]`.

| Setting | What it does |
|---|---|
| `keywords` | Specific words (tool names like n8n, Zapier, chatbot). A gig matches if one appears anywhere in it. |
| `titleOnlyKeywords` | General words like "automation". These only count in the gig's title, because in descriptions they match too many unrelated jobs. |
| `excludeWords` | Gigs containing any of these are skipped (for example "test automation", "commission"). |
| `freelancerSearches` | Each item is a separate search on Freelancer.com. |
| `himalayasSearches` | Each item is a separate search on Himalayas. |
| `minBudgetUSD` / `minHourlyUSD` | Skip Freelancer.com gigs paying less than this, converted to USD (defaults: 50 fixed, 10 per hour). |
| `extraRssFeeds` | Any RSS feed links to check too. Items must match your keywords. |
| `maxAgeHours` | Ignore posts older than this (default 72). |
| `maxAlertsPerRun` | The most messages per run (default 10). Extra gigs are sent on the next run. |
| `firstRunAlerts` | How many gigs to send on the very first run (default 5). |
| `openToRegions` | Location words that mean a job-board role is open to you (see [Only roles open to you](#only-roles-open-to-you)). |
| `myCountry` / `skipCountries` / `skipCurrencies` | Same as the variables in step 5. Use the variables instead if your repository is public. |

## Only roles open to you

With the `MY_COUNTRY` variable set (step 5), every gig is checked for where applicants may live:

- **Job boards with a location field** (RemoteOK, We Work Remotely, Himalayas, Working Nomads, Dynamite Jobs, Remotive, Jobicy, Remote Africa): the location must name your country, or a region that covers it. That means worldwide, anywhere in the world, global, Africa, West Africa or EMEA. A CET/GMT/UTC+1 time zone also counts, because it matches West African working hours (WAT is UTC+1). Lists that name other countries only, like "US Only", "Europe" or "USA, Canada, South Africa", are skipped. "South Africa" doesn't count as Africa.
- **Freelance and forum posts** (Freelancer.com, the n8n, Make and Bubble forums, Hacker News, NoDesk, Jobspresso): these rarely state a location, so they're kept unless they limit who can apply, for example "US only", "must be based in the UK", "authorized to work in the United States" or "Remote (US)".
- **Alerts from job boards show a 📍 line** with the allowed locations, for example "📍 Worldwide" or "📍 Nigeria + 40 more countries".

To add a region, put it in `openToRegions` in `config.json`. To turn the check off, delete the `MY_COUNTRY` variable.

The check reads what the post says, so it can't catch a limit the post never mentions. If a job turns out not to accept your country, add a distinctive word from it to `excludeWords`.

## Add Google Alerts

Google Alerts can watch the whole web for phrases like "hiring n8n developer" and feed them to this bot.

1. Go to **google.com/alerts** and sign in.
2. Type a phrase in quotes, for example `"hiring n8n developer"` or `"need a make.com expert"`.
3. Click **Show options** and set **Deliver to** to **RSS feed**. Click **Create Alert**.
4. Next to the alert, click the RSS icon and copy the link from your browser's address bar.
5. In `config.json`, paste it into `extraRssFeeds`, for example `"extraRssFeeds": ["https://www.google.com/alerts/feeds/..."]`. For several feeds, separate them with commas.

An alert's result only reaches you if its title contains one of your keywords.

## Good to know

- **Timing:** GitHub's own schedule may run hours apart, which is why step 7 adds an outside timer. Timer runs start within seconds.
- **Commits from github-actions:** after each run that sends gigs, a small commit called "Remember sent gigs" updates `state/sent.json`. That file is how it remembers what you already got.
- **Private repository:** private repositories get 2,000 free minutes a month. In `.github/workflows/gig-alerts.yml`, change `"4-59/10 * * * *"` to `"4,34 * * * *"` so it runs every 30 minutes and stays free.
- **If a run fails** (for example, a wrong token or chat ID), GitHub emails you. Open **Actions**, click the red run, then **Look for new gigs** to see the reason. "chat not found" means the chat ID is wrong, or you haven't pressed **Start** in your bot.
- **If one source is down**, the others still run, and the run log shows a warning for it.
- **Auto-pause after 60 days:** GitHub pauses schedules in public repositories after 60 days with no activity. The "Remember sent gigs" commits count as activity, so it stays on while gigs keep arriving. If it ever pauses, open **Actions → Gig alerts → Enable workflow**.
- **Run log:** each run lists every matching gig and the word that matched it. Use this to tune your keywords.

## Not included

- **Upwork:** has no public job feed since 2024.
- **Reddit:** blocks automated reading without an approved API app.
- **LinkedIn and Facebook groups:** don't allow automated reading.
- **X (Twitter):** reading posts through its API is paid. Use a Grok automation for X instead.
- **GitHub bounties:** issues labelled "bounty" turned out to be mostly spam and crypto schemes.
