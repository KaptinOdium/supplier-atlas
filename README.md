# Supplier Atlas

Select **Scan all suppliers** to start a new research run. The Atlas agent checks public sources, follows up on leads, and saves dated reports with their evidence links. The browser matches those reports against the entire shared supplier list. Opening the workspace retrieves your latest successful agent run alongside the existing feeds. The map and supplier table initially show suppliers with yellow or red signals. Clear **Yellow or red only** to see the full list.

The **Industry reports** section includes production incidents, labor action, logistics disruption, cyber incidents, recalls and financial distress. You can browse the evidence even when there is no supplier match. The scheduled public feed refreshes three times daily. Each manual scan also checks live sources and identifies any that were unavailable.

Atlas compares public evidence with the shared supplier list in the browser. Owners also scan the saved project register. A member can include a reviewed JSON register in the current tab. Each scan shows which sources returned evidence, when saved records were reviewed and which feeds were unavailable. A yellow signal marks a site for review. A red signal requires recent evidence of an active operational disruption at the named site.

Under **Manage supplier list**, owners and editors can import a CSV or TSV file, paste an Excel table, and save changes to the shared list. The required columns are Name, DUNS, Country and City. Optional Latitude and Longitude columns accept coordinates. DUNS values stay as text. If an owner previously saved a list in this browser, **Export previous browser list** downloads that separate list as a CSV.

The map uses supplier coordinates or approximate city locations from the bundled GeoNames gazetteer. Members can inspect geographic precision and evidence for each flagged site. An optional online location lookup sends the selected city and country to Nominatim.

## Check incident coverage

Open **Coverage** to inspect **Sources**, **Countries** and **Categories**. Choose **Gaps only** to show incomplete checks. A successful request can return zero records. **Pending** means the collector has not reached that query. **At limit** means the provider may have truncated its results. **Out of date** means a country or category result is over six hours old, or the last agent result is over 24 hours old. Check **Unresolved** country names in the supplier register.

The [incident collector](https://github.com/KaptinOdium/supplier-atlas/actions/workflows/incident-coverage.yml) rotates through a fixed list of 249 countries and territories and 23 incident categories. It runs on an hourly GitHub Actions schedule, prioritizes the oldest attempts, and publishes checkpoints on the `atlas-incident-data` branch. Each hourly run attempts up to 120 requests, including retries. At that rate a rotation takes roughly three runs. Start times depend on GitHub Actions. A failed refresh retains its last good results for up to 48 hours with their original check times. New checks respect provider backoff and are spaced at least 21 seconds apart. If a country and category both reach their limits, the collector also checks their intersection.

The browser merges this public dataset with the worldwide one-day feed by incident ID. It checks for updated incident results about every 15 minutes while the workspace is visible and pauses while evidence is open. The browser applies the supplier list locally, using a 24-hour event window and up to 24 hours ahead for warnings. The collector has no access to the private list. **Scan all suppliers** also requests a new agent run. Labor actions come from industry reports and the agent. Saved private reviews remain separate.

**Checks complete** describes retrieval for configured sources and supplier countries. It cannot guarantee that every incident was reported or that a facility was affected.

Atlas requests 2,000 records per Global Incident Tracker query. The provider normally returns 800 and returned at most 2,000 in our tests. A full worldwide response is a sample. The dashboard shows how many additional records the country and category checks supply after removing duplicate IDs. Atlas screens the combined set and flags individual searches that may be incomplete. The agent's separate ten-report summary does not restrict the dashboard's incident coverage.

The agent spaces GDELT searches at least six seconds apart on each running worker. Each search can retry once after a timeout, network error, rate limit or transient server error. The worker honors `Retry-After` and skips waits that run past the scan budget. These retries cover public news requests only. They never start another agent scan or retry a model call.

If a live S&P Global or worldwide GDELT search fails, the agent checks the scheduled news archive. Each backup requires a successful check of that specific source within 72 hours and only includes recent, eligible headlines. **Backup active** means scheduled samples cover all unavailable searches. The samples can miss newer stories and remain visible under **Gaps only**. Expand **Source details** to compare the live errors, original check times and eligible counts. **Partial** indicates at least one check still lacks a usable backup. Saved scans keep their original evidence until a new scan is requested.

Run `python -B -m unittest discover -s scripts` to test the collectors offline. The incident job uses `scripts/collect_incidents.py` and `docs/data/incident-scope.json`. Its publication branch contains public incident metadata only in `data/incidents.json`.

## GitHub Pages

The application requires an active Atlas account to load supplier records. The repository contains the browser application, public geographic data and public industry report metadata.

GitHub Pages serves the `docs/` folder on `main`. [Open Supplier Atlas](https://kaptinodium.github.io/supplier-atlas/) and sign in with your Atlas account.

To open Atlas locally, run `python -m http.server 8000 --bind 127.0.0.1 --directory docs` from the repository root and open [Supplier Atlas on this computer](http://127.0.0.1:8000/). Sign in with your existing Atlas account.

Run `node --test "tests/*.test.mjs"` from the repository root. Geographic data, map software and screening sources are documented in the [attributions](docs/ATTRIBUTION.md).
