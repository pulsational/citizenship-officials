# citizenship-officials

Every day this repository fetches the current U.S. officials that some civics test answers depend on: members of the House (including vacant seats), senators, governors, state capitals, and the national officeholders. It validates the data and publishes:

- **https://pulsational.github.io/citizenship-officials/officials.json**
- **https://pulsational.github.io/citizenship-officials/photos-manifest.json** and `photos/<id>.jpg`: portraits only for officials whose photo is **not** already bundled in the app (new members, new governors)

Nothing else is on the site. A citizenship-test study app reads them at startup. If a file can't be fetched, is malformed, or is older than the copy bundled in the app, the app uses its own copy instead (a person without a photo is shown with initials).

每天抓一次「会随选举变的答案」（众议员和空缺席位、参议员、州长、首府、全国类），校验通过后提交回本仓库的 `public/`，再用 GitHub Pages 发布 officials.json，以及 app 没打包的那些人的照片和照片清单。

## Sources

All of these are public official pages. They are fetched one at a time, one second apart, with the fixed User-Agent `citizenship-officials/1.0`. There are no retries with different headers and no fallback to another site. Each page has 60 seconds. If the House clerk or senate.gov page can't be read, the whole run fails. If one of the 100 state pages (usa.gov, nga.org) can't be read, only that state keeps its previous governor and an issue is opened; after a 403 or 429, or three failures in a row, that site is not asked again in the run.

| Data | Source |
|---|---|
| House members, party, vacant seats (footnote text) | https://clerk.house.gov/xml/lists/MemberData.xml |
| Senators, party, bioguideId | https://www.senate.gov/general/contact_information/senators_cfm.xml |
| Governor name, governor's office city (checked against the capital) | https://www.usa.gov/states/&lt;state&gt; (50 pages) |
| Governor party, cross-check of governor name | https://www.nga.org/governors/&lt;state&gt;/ (50 pages) |
| Speaker of the House | https://clerk.house.gov/, https://www.house.gov/leadership, https://www.speaker.gov/, https://www.uscis.gov/citizenship/testupdates |
| Other national officeholders (President …) | `src/data/bank.json`, the `current_answers` from the USCIS civics test updates page (not fetched) |

The USCIS civics test updates page itself is **watched, not used**: see [USCIS test updates watch](#uscis-test-updates-watch).

## Validation (any failure stops the run, so nothing is committed or published)

- Exactly 50 states, 2 senators each, 50 governors, a capital for every state.
- House: a seat the clerk lists with no name and no vacancy footnote is neither a member nor a vacancy: `unfilled` names it, and until it is filled that state lists no representatives at all (`withheld`, with the date it began; real vacancies are still written) so that a ZIP split between two districts never gets the other district's member. An issue names the states. More than 150 such seats stops the run.
- Before the new Congress starts, 3 or more new senators at once means the senate.gov list changed early: the previous senators are kept.
- House: members plus vacancies plus unfilled plus withheld seats equal 435, and the seats are exactly the 435 districts in `src/data/zctaDistricts.json`.
- Required fields are present: name, accepted answers, party, and bioguideId for members of Congress.
- Governors: usa.gov and nga.org must name the same person. If they do not, only that state keeps its previous governor, an issue is opened, and everything else is published. More than 5 such states outside the calendar at once stops the run: then a source is broken.
- Exception: a person can write a governor pin in `pipeline/officials/overrides.json` (see below). It is only used when usa.gov and nga.org disagree, nga.org names exactly the pinned person with the pinned party, and the pin has not expired. Any other mismatch keeps that state's previous governor.
- `dataVersion` never goes backwards. It increases by 1 only when people or parties change.
- If more than 20 seats change at once, the run stops for a human to check. Changes that a transition is expected to bring do not count (see below); `allow_big_change` is still there for the rest.
- Finally, the app's own `parseOfficials` (`src/officials/index.ts`) must accept the file.

## Transitions (`pipeline/officials/transition.ts`, `pipeline/officials/calendar.json`)

`calendar.json` lists when the next Congress starts and which governor takes office on which day, with sources. It never puts a name in the list by itself.

- **Nobody is changed early.** If an official page names the new person before the day, the old one stays. A governor's day counts from 21:00 UTC, the new Congress from noon Eastern.
- **Governors:** from that moment on, one of the two official pages naming the person in the calendar is enough.
- **House:** a member list of the next Congress that shows up early is not used. Once the Congress has started, any number of changed House seats is fine.
- **Speaker:** read from clerk.house.gov, house.gov/leadership, speaker.gov and the USCIS test updates page. A new Speaker needs two of the four, a seat in the new House and the majority party. From the start of the new Congress until then, the two Speaker questions are left out of `officials.json`; the app then shows the official text that points to uscis.gov/citizenship/testupdates.
- One senator instead of two (a seat waiting for an appointment) is published as it is and reported.
- If the photo step is blocked, the list is published with the previous photos.
- Everything a person should look at is written to `attention.json`; the workflow opens one issue for each (`要人看：…`) and closes it when it is gone.
- In January the job also runs at 22:00 UTC, and every two hours or so on January 3 and 4.

`node test/transition.test.ts --show` prints a rehearsal from December 31 to January 5.

## Governor pins (`pipeline/officials/overrides.json`)

usa.gov can lag nga.org by days or weeks after an inauguration, and until they agree the state keeps its previous governor. After a person has checked a governor against an official state source, they can add a pin: state, office (`governor`), name, party (D / R / I), source URLs (https), `verifiedAt` and `expires` (YYYY-MM-DD, expires must be later). The pin supplies the name and party in `officials.json` and is listed in `CHANGES.md` under "手动 pin".

- Used only when usa.gov and nga.org disagree, nga.org's name equals the pin's name, nga.org's party equals the pin's party, and today is not after `expires`.
- usa.gov and nga.org agree again: the run passes and logs a notice that the pin can be deleted.
- Expired and still needed, or nga.org does not match the pin: that state keeps its previous governor and an issue is opened.
- The state of each pin (`in-use` or `removable`) is written to `manifest.json` and shown on the line in `runs/`, for example `没变化 · pin AK 在用`, so nobody has to open the job log.
- A malformed file fails the whole run. A missing file means no pins.

## Run locally

```sh
node -v                     # 24.22.2 (.nvmrc)
npm test                    # offline, uses the saved pages in scripts/officials/src
node pipeline/officials/run.ts --out out --prev public/officials.json --prev-photos public
node pipeline/officials/site-check.ts site   # what the workflow runs on the site directory before publishing
```

`--no-photos` skips the photo step entirely (officials.json only).

## Files

- `.github/workflows/officials-daily.yml`: the daily job. It runs at 14:00 UTC and can also be started by hand. It uses only this repository's own `GITHUB_TOKEN`; there are no other secrets.
- `pipeline/officials/`: fetch, build, validate and write the output.
- `scripts/officials/build.ts`: parses the source pages. `scripts/officials/src/` holds saved copies of the source pages, used by the tests.
- `src/officials/`: the data format and validator, shared with the app.
- `src/data/zctaDistricts.json`: the 435 congressional districts, from the 119th Congress Census relationship file. It has to be replaced when the 120th Congress starts on 2027-01-03.
- `public/officials.json`: the published file.
- `runs/`: one line per run (see Run log). Not published.
- `public/photos-manifest.json`, `public/photos/<id>.jpg`: the published photos. They are committed back so the next run reuses them (`--prev-photos public`) instead of downloading them again; like `officials.json`, they are committed only when an entry really changed.

## Run log

Every run appends one line to `runs/<UTC year-month>.md` (for example `runs/2026-11.md`): the time in UTC and Pacific time, a link to the Actions run, and the result. The result is one of:

- `没变化` (no change)
- `名单变了：…` (the list changed): which state, which office, old name → new name, including vacancies
- `照片变了：…` (photos changed): whose photo, added, replaced or removed
- `失败：…` (failed): the step that failed

After the result, the same line also carries the USCIS watch result: `USCIS 没变` (unchanged), `USCIS 变了（…）` (changed, issue opened), `USCIS 检查失败：…` (could not check, issue opened) or `USCIS 这一步没跑` (the step did not run because the tests failed).

The line is committed every day, even when nothing changed, in its own commit that contains only that file (`run log：…`). `runs/` is not published to the site, and the app never reads it: the app decides whether to use new data from the content of `officials.json` and the photo manifest only.

## Photos

- `pipeline/officials/bundled-photo-ids.json` lists the photos bundled in the app as **id + name** pairs. A person is skipped only when both the id and the name match (names are compared after trimming and collapsing whitespace; nothing else is changed). When the same id gets a different person (for example `gov-CA` after a governor election, since governor ids are per state), the name no longer matches, so the new person is looked up and published like any other new face.
- That file is **regenerated by hand, only when the app's bundled photos change (at an app release)**, with `node pipeline/officials/bundled-ids.ts <app>/assets/officials/photos-manifest.json <app commit> > pipeline/officials/bundled-photo-ids.json`. The `appCommit` field records which app commit it came from. If it can't be read, the run fails.
- Source: Wikimedia Commons, found through Wikidata (bioguide id for members of Congress, current "Governor of …" for governors). Licenses are allow-listed (public domain, CC0, Copyrighted free use, PDM-owner, and CC BY / CC BY-SA with a named author); anything else is skipped and the app shows initials.
- Wikidata and Commons requests use the same User-Agent. A 403 fails the run; a 429 waits 90 seconds and repeats the same request, at most 3 times.
- Each photo is a 160 px wide JPEG under 15 KB with EXIF/ICC/XMP and comment segments removed. `photos-manifest.json` records, per photo, the id, `file` (relative to the site root, always `photos/<id>.jpg`), `sha256`, `bytes`, and the license and attribution fields (`license`, `licenseUrl`, `artist`, `credit`, `restrictions`, `filePage`, `commonsFile`, `attributionRequired`).
- Before publishing, `pipeline/officials/site-check.ts` fails the run if the site directory holds anything other than `officials.json`, `photos-manifest.json` and `photos/<id>.jpg`, if a photo and its manifest entry disagree (sha256, size, path), or if a bundled (id, name) pair shows up.

## USCIS test updates watch

The national answers (President, Vice President, Speaker, Chief Justice, the President's party, number of justices) come from `current_answers` in `src/data/bank.json`, which were copied from the USCIS page at `meta.testupdates_url` (https://www.uscis.gov/citizenship/testupdates, last reviewed `meta.testupdates_reviewed`). The daily job does not fetch those names. Instead, every run checks whether that page changed:

1. Fetch the page once (User-Agent `citizenship-officials/1.0`, 30-second timeout, redirects followed). A 403, 429, any other non-200, or a timeout counts as a failure. There is no retry with other headers.
2. Normalize: keep only the "Civics Test … Updates" sections inside `<main>`, up to "Last Reviewed/Updated". Navigation, scripts and the date stamp are not part of it. For each question keep the question text; for the national questions also keep every accepted answer. Questions whose answer is "Answers will vary" (senators, representative, governor) keep only the question text.
3. Check the structure: an empty page, no `<main>`, no "Updates" sections, or a missing President / Vice President / Chief Justice / Speaker question (or one without answers) is a **failure**, never "unchanged".
4. Hash the normalized text and compare it with `uscis/testupdates.json` (the 09/18/2025 version of the page).

| Result | What the job does |
|---|---|
| Unchanged | Run log says `USCIS 没变`. |
| Changed | Opens an issue titled `USCIS testupdates 变了` with the old/new diff and the run link. Does **not** change `officials.json`, the answers, or `uscis/testupdates.json`. |
| Failed (403, timeout, structure) | The step is marked with a warning (yellow) and opens an issue titled `USCIS testupdates 抓取失败` with the reason. The officials update continues as usual. |

If an issue with the same title is already open, the job comments on it instead of opening another one (and skips the comment if that new hash was already reported).

After a person has checked a change and updated the answers in the app's question bank, accept the new version by copying the `testupdates.json` from a run into `uscis/testupdates.json`:

```sh
node pipeline/uscis/testupdates.ts check --baseline uscis/testupdates.json --out uscis-out   # fetches the live page once
cp uscis-out/testupdates.json uscis/testupdates.json
```

`test/fixtures/uscis/` holds real copies of the page from before and after the 09/18/2025 update (Wayback Machine originals and direct fetches), used by `test/uscis-testupdates.test.ts`.

