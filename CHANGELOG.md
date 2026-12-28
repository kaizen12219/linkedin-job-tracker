# Changelog

## 0.12.13 — 2026-12-28

- Reopen the same LinkedIn listing after a details-loading timeout. Each retry gives the posting a fresh load and review window while the card can be safely reopened.

## 0.12.12 — 2026-12-25

- Treat recommended sourcing targets as guidance when verifying years of experience. A separately stated required minimum still applies.

## 0.12.11 — 2026-12-25

- Continue past duplicate or banned LinkedIn companies when their cards refresh during classification or reporting.

## 0.12.10 — 2026-12-18

- Give LinkedIn job descriptions up to three minutes to load and retain a full review period for late-loading descriptions during collection.

## 0.12.9 — 2026-12-18

- Keep the research polling schedule during new captures, process accepted jobs ahead of new submissions, and check for completed work when the browser queue fills.

## 0.12.8 — 2026-12-14

- Confirm LinkedIn description loading from a newly mounted About section and the rendered posting ID, including listings with identical text. Describe unconfirmed matches without labeling the text stale.

## 0.12.7 — 2026-12-14

- Skip clearly excluded LinkedIn job titles before opening their descriptions, so Staff listings do not stall collection on repeated description text.

## 0.12.6 — 2026-12-13

- Collect an already-open LinkedIn job without requiring its description to change when the posting ID, title, and company confirm it is the same listing.

## 0.12.5 — 2026-12-11

- Continue LinkedIn collection past already dismissed cards when LinkedIn shows a dismissal notice without an Undo button.

## 0.12.4 — 2026-12-11

- Use the research session’s interpretation of fully remote work when the workplace label needs verification. Check its quote against the captured posting, and continue rejecting explicit conflicts such as required office attendance.

## 0.12.3 — 2026-12-10

- Keep LinkedIn collection running when selecting a job briefly removes the search keyword from the URL. Wait for the original search to return before continuing.

## 0.12.2 — 2026-12-09

- Match LinkedIn browser titles when the role or company contains pipe separators, and include the actual tab title in timeout reports.
- Stop LinkedIn collection at the first processing failure and keep its error and selected card visible.

## 0.12.1 — 2026-12-07

- Keep LinkedIn collection running when selecting a job changes only the search route or attribution parameters. Accept the selected card’s posting link during an active search.

## 0.12.0 — 2026-12-07

- Bundle a standalone research service with the extension. The installer sets it up independently of ApplicantAlly and the popup opens Codex browser sign-in through it. Jobs and enabled profiles still use the selected ApplicantAlly data folder.

## 0.11.2 — 2026-12-07

- Confirm LinkedIn card loads by matching the tab title to the selected role and company, then wait for the new description. Use the selected card’s posting link for capture.

## 0.11.1 — 2026-11-11

- Keep profile-selection explanations out of the job's Notes/Info field, including unresolved selections. Retain the selected profile, overall-years checks and explanations in the research record; keep unresolved explanations available in the capture result.
- Preserve the job's source link, application contacts, remote-work evidence and other existing notes.

## 0.11.0 — 2026-11-09

- Choose the most relevant enabled registered US profile using its documented facts, replacing fixed name, title, data-role and five-year routing rules. Require enough documented overall experience; specialty-specific and preferred years inform relevance only.
- Read and verify saved profile revisions, send factual work/education/skill excerpts to the existing research session, and check the chosen profile, cited facts and non-overlapping employment dates locally. Missing dates do not invent tenure; month-only dates use conservative bounds and technical internships are identified as such.
- Save otherwise eligible jobs as Pending with a blank profile and a specific explanation when no enabled profile has sufficient evidence. Retain selection reasons in Info, guard profile changes before saving, and preserve the frozen policy of already admitted version 1 captures.
- Pair with research helper 2.4.0. Report an unsupported older running helper clearly. Keep independent engineering, seniority, remote-work, application-route, duplicate and save-ownership checks.

## 0.10.0 — 2026-11-06

- Add Miles Lacy for verified US data engineering roles, ahead of Senior/title and required-experience routing. Resolve the enabled registered profile, including `miles-m-lacy`, and report an unavailable or ambiguous Miles profile instead of falling back to another candidate.
- Separate data engineering from AI/ML in the research criteria. Production pipelines, ETL/ELT, warehouses and engineering of analytics data platforms/models can select Miles; AI/ML and reporting alone retain their own classification. Preserve all role, seniority, remote, application-route and exact-evidence checks.
- Freeze Miles with each capture when available, update the popup to list all three US profiles, and retain older research helper compatibility for clear data engineering titles with verified engineering evidence. Use helper 2.3.0 for semantic data-engineering classification under generic titles.

## 0.9.7 — 2026-11-06

- Select Kevin Lee for eligible US Senior/Sr/Architect titles even when the required experience is below five years, and for every eligible US role with no stated required years, including ordinary/mid-level roles.
- Reserve Jagjeet Wani for other eligible US titles with an explicit required minimum below five years. Keep the lower bound for required ranges such as 3–5 or 4–7, ignore preferred years, and retain exact-description evidence and all independent eligibility checks.
- Pair with research helper 2.2.5 guidance and shared routing while preserving experience extraction and compatibility with helper 2.2.4; the extension applies the final profile selection locally.

## 0.9.6 — 2026-11-04

- Accept an unchanged description when the current selection has an independently verified public response matching that exact job, instead of incorrectly treating identical text as the previous job's description.
- Keep an authorized collection selection alive when LinkedIn recycles its result card and the rendered job details still match. Preserve selection ownership, Stop, search-change, and wrong-job checks.
- Report the actual loading, selection, mismatch, or stability failure in the main not-saved reason. Keep bounded loading waits and distinguish a description-loading timeout from details that loaded but could not be safely associated with the selection.

## 0.9.5 — 2026-11-04

- Accept a clear remote-work title when the workplace label is unknown or missing, including “Senior ERP (Workday) Engineer - Remote.” Keep the exact title as remote evidence instead of requiring a second remote statement in the description.
- Apply the same remote-title rule in the research prompt, completion tool, worker verification and extension save verification. Keep Hybrid and On-site description checks and reject conflicting required office attendance or titles that refer to remote technology rather than a remote work arrangement.
- Pair with research worker 2.2.4; preserve existing profile routing and independent engineering and application checks.

## 0.9.4 — 2026-11-04

- Accept required experience written as “eight (8) plus years” and other plus-word year requirements. Keep exact quoted evidence and lower-bound range validation, so a valid eight-year requirement can select Kevin without a rejected research callback.
- Pair with research worker 2.2.3, which recognizes code-level maintenance/debugging and hands-on low-code application architecture as engineering, with the same independent seniority, remote and application checks.

## Research worker 2.2.2 maintenance — 2026-11-04

- Correct false skips of developer roles whose short descriptions establish engineering through qualifications or recruiter notes rather than explicit daily duties. Recognize Salesforce and full-stack .NET/C# engineering in role context, with the same guidance in the prompt and completion tool.
- Keep exact quoted evidence and all existing seniority, remote, application-route and profile checks. Bare technology lists in administrative or support roles remain insufficient.
- Keep the extension at 0.9.3; this criteria update changes the research worker only.

## 0.9.3 — 2026-11-04

- Repair research startup after an application update removes the original Node runtime. The Windows helper now installs and verifies its own runtime, preserving running copies across later helper updates.
- Let **Sign in with ChatGPT** reconnect an offline research worker before opening sign-in, with one bounded recovery attempt and shared handling for repeated clicks. Reconnect checks for an already-running worker and confirms startup after a native connection drops.
- Replace the misleading reload-only recovery error with repair guidance. Clear stale offline sign-in messages, refresh models after account recovery, and prevent older status replies from overriding a successful reconnect.

## Research worker 2.2.1 maintenance — 2026-10-28

- Restore corrupted research state from original session evidence while preserving existing jobs, reports, browser queues and damaged originals. Existing pending captures retry with their original identities and frozen settings.
- Flush and verify worker state before acknowledging work, retain checksum-protected recovery generations, and restore a damaged primary from the latest verified generation. Stop for repair if the latest recovery copy is damaged rather than rolling back accepted work.
- Keep the extension at 0.9.2; this update changes the standalone research worker only.

## 0.9.2 — 2026-10-24

- Give folder status and the last collection result full-width rows, with folder actions in their own row, so long messages cannot squeeze and overlap the popup controls.
- Keep the collection stop reason readable in the popup while preserving its full technical diagnostics in stored run history.

## 0.9.1 — 2026-10-24

- Refresh sign-in status when refreshing models or returning to the popup, so an earlier worker-update error clears after the worker becomes available.
- Clearly mark an already signed-in session and disable its sign-in button instead of offering a click that needs no browser login.

## 0.9.0 — 2026-10-23

- Add **Sign in with ChatGPT** in the popup to open the local Codex research process's official browser login, without terminal commands or copying credentials.
- Show sign-in state, safely reopen a pending attempt, and refresh models after completion. Signing in leaves collection, captured jobs, profiles and model preferences unchanged.
- Restrict sign-in initiation to the extension popup and official HTTPS login pages. Keep account details and tokens out of popup responses and stored tracker data.

## 0.8.25 — 2026-10-23

- Persist and acknowledge newly captured research requests without waiting behind an older worker poll or native save. Preserve original request identities, settings, profile rules and destinations while processing queued work separately.
- Keep optional result toasts, card styling and popup profile updates out of the research processing path, so an unresponsive page cannot block later captures.
- Give a delayed runtime reply a short delivery grace before reporting its timeout, without resending the operation. Record which operation timed out, retain uncertain capture status and make Stop cancel pending reply waits.

## 0.8.24 — 2026-10-23

- Ignore loading indicators inside individual Jobright cards when checking whether the results feed is loading, so a card's spinner cannot prevent collection from reaching and retrying the bottom of the list.
- Require an end-of-jobs message to retain a visible area after intersecting the viewport and all ancestor clipping regions. An end message hidden by nested clipping cannot finish collection.

## 0.8.23 — 2026-10-23

- Keep automatic Jobright collection and Stop responsive when an optional not-saved report never replies. Bound the report wait, release it on Stop, and ignore late acknowledgements without retrying a capture.
- Acknowledge failure reports and saved-status updates after their outbox is persisted, then deliver report files separately. A slow report file can no longer block later reports, research outcomes or confirmed-save notifications.
- Preserve report destinations and history across deferred delivery. A late write cannot acknowledge or remove a newer update for the same report.

## 0.8.22 — 2026-10-23

- Retain verified Jobright results-link and filter snapshots across asynchronous transitions. When the page has already returned to results but its filters temporarily unmount, reopen the same observed results link once after a hydration grace period, then require freshly restored, identical search controls before collecting another job.
- Reconcile that return transition after paced waits, company checks, reports, accepted captures and active checkpoints. Preserve accepted capture counts before navigation recovery, and avoid recovery actions during final shutdown.
- Prefer fresh complete search preferences over cached raw button text, so decorative topbar updates cannot falsely report a changed search.
- Report an unrecoverable results return once within its 90-second deadline; failure reporting cannot start a second recovery attempt.
- Continue rejecting changed searches, altered or hidden results links, missing initial filter proof, and user Stop. Add prior-results proof diagnostics for any remaining return timeout.

## 0.8.21 — 2026-10-23

- Keep Jobright waiting and retrying bottom loading when its infinite feed is quiet. Remove the 30–75-second silence heuristic that could incorrectly report the last results page; successful completion now requires a stable, visible end-of-jobs message in the results list.
- Wait through delayed Jobright loaders without a fixed results-loading deadline, while retaining Stop, frozen-search checks and errors for scrolling that cannot move. Retry the bottom threshold from farther above it, and use the actual outer/page scroll owner where needed.
- Treat Jobright as one virtualized feed so recycled mounted card sets cannot cause a false repeated-page failure. Keep exact selected-job verification, save deduplication and Kevin/Jagjeet routing.
- Preserve startup/return errors in the popup's last-run reason as well as errors raised after collection begins.

## 0.8.20 — 2026-10-23

- Find Jobright's actual results scroll container, including nested lists. Verify scroll movement instead of looping forever after a no-op scroll request.
- Re-enter the bottom loading threshold during end confirmation so a temporarily busy feed receives another scroll event. Allow a longer quiet window for delayed background-page loads, and continue collecting delayed batches while retaining Stop, search and exact job identity checks.
- Keep repeated resume requests for the same preparing or running Jobright session from invalidating its navigation guards and stopping collection.
- Retain bounded collection finish/stop/error reasons in local diagnostics and the popup after the temporary page notice disappears.

## 0.8.19 — 2026-10-23

- Accept German year units and number/range wording in exact job-description evidence. Route adorsys's required 2–3 years to Jagjeet using the lower bound, while rejecting incorrect upper bounds and unrelated evidence.
- Recheck unvisited jobs after saving a collection checkpoint and after asynchronous end confirmation. A Jobright batch arriving at either boundary continues collecting instead of being included in a premature finished result.

## 0.8.18 — 2026-10-22

- Verify the lower bound of spelled-out and mixed experience ranges, including “Three to five years.” Accept the required three-year minimum for Jagjeet and reject an incorrect five-year result; preserve exact job-description evidence checks.

## 0.8.17 — 2026-10-22

- Confirm the end of Jobright's infinite results list with repeated bottom probes and 30 seconds of unchanged, readable results without a loading indicator. Delayed batches, growing lists and short first pages continue collecting; loading that cannot settle is reported instead of marked finished.
- Recheck Stop and the frozen search after end confirmation so waiting for more jobs cannot capture from a changed search or resume a stopped run.

## 0.8.16 — 2026-10-22

- Keep Jobright collection running when an untouched job card disappears or changes identity before selection. Record that card as unavailable and continue to other jobs while preserving exact identity, search, cancellation and save checks.
- Remove duplicated diagnostic text from failure-report summaries. Preserve the specific cause in the bounded, redacted `job.verificationReason` field, alongside description diagnostics and extension version.

## 0.8.15 — 2026-10-21

- Recover Jobright returns where the detail route closes but the committed search controls disappear. Retain the visible exact results link verified before the tracker's own close, then permit that same unchanged link once if the results remain unreadable.
- Preserve Stop, current-search and observed-filter checks during recovery. Reject replaced, hidden or retargeted links and keep complete visible search controls mandatory before selecting or saving another job.
- Add bounded pre-close navigation-proof diagnostics for any remaining return timeout.
- Recognize genuine LinkedIn titles containing Search or Results, including Conversational Search. Reject whole navigation labels instead of excluding those words from every job title.

## 0.8.14 — 2026-10-21

- Allow up to 90 seconds of elapsed time for Jobright results and committed filters to return after closing details. Keep Stop and changed-search checks active throughout the wait.
- Ignore hidden, disabled or ambiguous detail close controls. If closing stalls, allow one visible, observed results link for the exact same search; retain selected-job identity and description checks.
- Record bounded return-state diagnostics when the results view cannot recover. Keep ApplicantAlly saves, AI eligibility decisions and Kevin/Jagjeet profile routing unchanged.

## 0.8.13 — 2026-10-21

- Keep bounded recovery polling when only failed research remains, so an approved worker repair can resume and import without another capture or reconnect. Persist probe order across extension suspension and retain destination, lifetime, cancellation and save guards.
- Recover explicitly authorized interrupted research under its original request and thread after verifying the exact interrupted turn. Preserve frozen job/model/profile settings and keep unrelated interruptions blocked.
- Report previously submitted Jobright jobs as skipped when collection restarts in the same page, without resubmitting them or relaxing active-card checks.
- Record bounded review timing and changed field names when detail verification times out, without logging URLs or description contents or relaxing identity/stability checks.

## 0.8.12 — 2026-10-21

- Retry and serialize research-worker file replacements when Windows temporarily locks the destination. Keep exhausted storage failures queued under the same request ID, and require durable decisions before publishing results or authorizing a save.
- Recover retained failed research requests only when the worker explicitly identifies a repaired storage failure. Preserve their original destination, model, job and profile rules; cancellation, expired requests and uncertain saves remain excluded.
- Bring the exact selected Jobright qualifications section into view while waiting for lazy content. Retain strict job identity and complete-description checks, and include bounded layout diagnostics with unreadable-detail reports.
- Match LinkedIn's `Sr`/`Senior` title spelling and explicitly separated leading `Remote` labels for the same verified job. Keep the remaining title, employer, ID and changed-description checks, and retain actual rendered title/company in bounded failure diagnostics.

## 0.8.11 — 2026-10-21

- Recover selected LinkedIn descriptions whose About section stays unhydrated in a hidden tab by reading that exact public job page in the extension worker. Verify job ID, title and company before using its description; recheck the live document and collector ownership before and after the credential-free request.
- Bound each public request to 20 seconds and 750 KB, allow at most two attempts within the existing readiness window, and reject unrelated redirects, login pages, mismatched or ambiguous content. Preserve closed-posting status and all existing eligibility/profile checks.
- Discard late description responses after Stop or a changed selection. Include bounded fallback status in failure diagnostics.

## 0.8.10 — 2026-10-21

- Recognize selected LinkedIn About headings rendered as paragraphs, ARIA headings or plain divs for description extraction and lazy loading. Keep exact heading labels and selected-job boundaries.
- Save bounded, redacted description-layout diagnostics with verification failures so missing content, loading state and panel boundaries can be distinguished without guessing. Retain the 90-second readiness wait, profile routing and capture checks.

## 0.8.9 — 2026-10-21

- Wait up to 90 seconds for slow job details and require the selected ID, company, title and changed description to settle. Recheck and review late description updates within a three-minute per-job budget; keep Stop and search-change cancellation responsive.
- Read selected LinkedIn descriptions from modern plain About sections and legacy description containers. Ignore loading placeholders and descriptions outside the selected job.
- Keep the selected LinkedIn card intact until capture is handed off or a bounded details failure is reported, then dismiss it. Remove the equal-description exception introduced in 0.8.8; a header or DOM replacement alone cannot authorize the previous job's text.

## 0.8.8 — 2026-10-21

- Allow separate LinkedIn postings of the same role to share description text when the selected ID, company and title match and a fresh description render is observed. Keep unchanged old bodies and mismatched identities blocked.
- Apply the same description-readiness rule to automatic and manual selection, and preserve the specific verification reason and extension version in LinkedIn failure reports.

## 0.8.7 — 2026-10-21

- Recheck LinkedIn's live top-frame URL when its browser message retains a previous job ID after in-page navigation. Accept only the captured job in the same active document; mismatched jobs, sources, documents and frames remain blocked.

## 0.8.6 — 2026-10-21

- Keep collecting when Jobright unmounts the selected card after opening its details. Require the exact previously selected ID, company, title and committed search to match the rendered detail metadata; changed or ambiguous cards remain blocked.
- Permit the bounded detail recovery to restore an unmounted card before rechecking its identity.
- Retain the specific detail-verification reason and loaded extension version in failure reports, including when the surrounding capture handler supplies only a generic reason.

## 0.8.5 — 2026-10-21

- Follow the same Jobright job when its card is remounted, using its ID, title and company instead of a stale DOM node. Match harmless casing differences and select the unique detail panel whose rendered metadata identifies that job.
- Reopen an unreadable detail view once before any capture, then report the specific verification failure and continue to subsequent jobs. Never retry an uncertain save.
- Allow a captured public external application link when Jobright omits its Apply control. Keep strict search, rendered-job identity, closure and profile-routing checks; show collection progress on the page.

## 0.8.4 — 2026-10-21

- Treat Jobright jobs with captured public external links like ordinary LinkedIn Apply jobs. Remove forced Easy Apply classification from the scraper, research client and local worker; portal-only or unusable originals still require route research.
- Accept engineering work described under qualifications as role evidence. Generic skill keywords alone remain insufficient, and candidate skill matching is not part of collection.
- Include the matching worker update and regression tests. Existing seniority exclusions, remote checks, identity verification, profile routing and coordinated Pending saves remain in place.

## 0.8.3 — 2026-10-21

- Verify Jobright captures against the current top-frame URL and document identity after in-page job navigation. A stale initial message URL no longer rejects the newly selected job; mismatched jobs, documents and frames remain blocked.
- Record pre-research identity failures in the existing failure reports with a specific reason code.

## 0.8.2 — 2026-10-21

- Preserve Jobright's committed search filters and card identities while its job-detail view fades the mounted results list, preventing a false "search changed" stop. Real filter changes still stop collection.
- Close the job-detail view before returning to the results to select or lazy-load more jobs.
- Distinguish match-score and company-chart progress bars from actual loading indicators so collection can reach subsequent results and finish normally.

## 0.8.1 — 2026-10-21

- Recognize Jobright's committed United States filter even when it uses the default topbar state. Ignore draft controls, setting icons and hidden measurement copies; reject conflicting visible countries.
- Keep Jobright collection running when job-card navigation drops homepage tracking parameters, while still detecting changes to search filters.

## 0.8.0 — 2026-10-21

- Add Jobright recommendations and job-detail capture with the same US eligibility checks, Kevin Lee/Jagjeet Wani profile selection, ApplicantAlly folder saves and failure reports as LinkedIn.
- Support two simultaneous automatic collectors per browser profile, including one LinkedIn tab and one Jobright tab. Each collector keeps its own search context, progress and stop controls.
- Reject a third collector without interrupting either active run. Keep a shortcut from an unsupported page available to stop all collectors in that browser profile.
- Coordinate saves from separate browsers through durable ownership claims in the existing research worker, while continuing to read and write ApplicantAlly files directly.
- Align extension, package and lockfile release versions and check their consistency before tests and packaging.

The 0.7.7 rollback selected an earlier implementation as the baseline. It did not freeze the version for subsequent releases; 0.8.0 includes the later fixes and features.

## Versioning policy

Use `major.minor.patch` and increment the version for each distributed update:

- **Patch**, for example 0.8.0 → 0.8.1: fixes and compatible maintenance without a new user-facing feature.
- **Minor**, for example 0.8.1 → 0.9.0: compatible new features or capabilities.
- **Major**, for example 0.9.0 → 1.0.0: incompatible changes to supported behavior, saved data or required setup. Record migrations in the release notes.

Update `manifest.json`, `package.json`, both root-package version fields in `package-lock.json`, and this changelog together. Dependency versions remain independent. Run `npm run check:version`, `npm test`, and `npm run package:extension` before distribution. A rollback establishes a code baseline; the next distributed change still receives its own higher version.
