# melberg

Overview page for projects on `*.melberg.app` (and anywhere else), hosted on Netlify (`melberg.app`).

## How it works

- `public/` is the static site (`index.html`, `app.js`, `projects.config.json`).
- The list is stored in **Netlify Blobs** (store `melberg`, key `state`), so the page shows it at once:
  1. the browser paints its own cached copy (localStorage) immediately,
  2. then reads the stored list from `GET /api/projects` (one fast read),
  3. then calls `POST /api/refresh`, which looks for new projects. The server does this at most
     every 10 minutes; other calls just return the stored list. Sources:
     - **Netlify sites** with a custom domain (needs env `NETLIFY_API_TOKEN`, a personal access
       token). One entry per site; the main address is the site's melberg.app domain, other
       domains are aliases (searchable).
     - **Public GitHub repos** of `githubUser` whose `<repo>.melberg.app` answers and that are not
       already a Netlify site.
     Each address is fetched to check it is up and to read the page's description (or title).
     Netlify password-protected sites get a "Password" tag.
- A found project drops out after failing the check twice in a row.

## Owner mode

Writes need the `ADMIN_TOKEN` environment variable on Netlify (functions scope). The token is kept
locally in `~/.config/melberg/admin-token`. Unlock owner mode in a browser once with

    open "https://melberg.app/#admin=$(cat ~/.config/melberg/admin-token)"

The token is saved in that browser and removed from the URL. In owner mode each card gets hover
buttons (Edit, Hide/Unhide, Pin/Unpin, Delete for manual entries), and a bar on top has
"Add project", "Check for new projects" and "Log out". Hidden projects are listed greyed at
the bottom (owner only), each with an Unhide button. Edits are kept apart from what
GitHub reports, so a refresh never overwrites them; "Reset" in the edit form drops them.
Manual projects can have any URL.

## Sorting, visits and stats

- Visitors can sort by Name, Recently updated (last deploy or push) and Newest (created).
  Pinned projects stay first.
- Opening a project sends a beacon to `/api/click` (owner clicks are not counted). Stored in
  Blobs: totals in `clicks`, and a daily log in `visits/YYYY-MM-DD` with time, country/city
  (Netlify geo), device, browser, OS, language and referring site. No IP address or full
  user-agent string is kept.
- Owner mode shows visit counts on cards and has the "Show visit counts to visitors" setting
  (off by default; when on, visitors also get the Most visited sort).
- `/stats.html` (owner only) shows visits per day, per project, countries, referrers, devices,
  browsers, operating systems and the latest 50 visits.
- **Paper feeds** (`paperFeeds` in the config): JSON lists of papers (e.g. `https://papers.melberg.app/papers.json`, written by the microdata-papers build). Each paper becomes its own card (category Papers, keywords from the feed, a "Draft" tag until status is final). A paper missing from an answering feed drops out.
- Cards show name, description and (for public repos) a GitHub icon; the address shows on
  hover. Owner settings: "Edit intro" (text under the heading; blank line = new paragraph,
  URLs become links), "Show visit counts", "Show keywords" (keywords hidden by default).
- Categories (one per project, e.g. Software, Papers) show as filter buttons; keywords show as
  chips that filter on click. Both are set in the edit form and searchable. Filtered views have
  shareable URLs: `?c=Papers`, `?k=microdata`.
- Public GitHub repos get a "Code" button on the card; set or change it in the edit form.

## Config (`public/projects.config.json`)

`githubUser`, `baseDomain`, `excludeRepos`, `excludeHosts`, `featuredHosts`, `featuredRepos`,
`repoToSubdomain` (e.g. `microdata-api` → `micro`). `manualProjects` only seeds the store the first
time; after that, add projects in owner mode. Changing the config needs a push (it is bundled into
the functions).

Optional env var `GITHUB_TOKEN` raises the GitHub API rate limit.

## Local development

    npm install
    ADMIN_TOKEN=$(cat ~/.config/melberg/admin-token) netlify dev

## Deploy

Pushes to `main` on `hmelberg/melberg` deploy automatically (publish dir `public`, functions in
`netlify/functions`).
