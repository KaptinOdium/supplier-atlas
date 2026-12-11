# Supplier Atlas sources and attributions

## Screening

Manual agent scans consult the public [AutoStrike calendar](https://kaptinodium.github.io/automobilewatch/latest-calendar.json) for dated labor actions. [RansomLook](https://www.ransomlook.io/) and [RansomPosts](https://ransom.privtools.eu/), which republishes Ransomware.live observations, provide leads for checking a company's statement and operating status. The agent searches Bing News, Google News and GDELT for current reporting and follow-up evidence. Each run records which sources responded. Individual reports identify their publisher or the service providing the article link.

Atlas screens publicly indexed S&P Global reporting for events affecting production or deliveries. This coverage depends on the news index and can miss publisher items. S&P's subscription products provide separate country-risk scores and structured event data. [S&P Global public research](https://www.spglobal.com/market-intelligence/en/news-insights/topics/global-risk-economics) · [Global Risk Data – Intelligence Events](https://www.spglobal.com/market-intelligence/en/solutions/products/risk-data-intelligence-events)

Atlas combines [Global Incident Tracker open data](https://globalincidenttracker.com/data) from worldwide, country and incident-type queries under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Atlas selects metadata fields, merges records by public ID and adds retrieval times and coverage statuses. Each displayed report links to its incident page and original publisher when available. Upstream sources retain their own terms.

The Global Disaster Alert and Coordination System (GDACS) supplies public disaster alerts and event footprints. Atlas links reported matches to the GDACS event and identifies the supplier location's precision in the basis for review. [GDACS](https://www.gdacs.org/)

The scheduled industry feed uses the GDELT Global Knowledge Graph to find public news reports. Each report links to its publisher. The browser also checks the GDELT DOC index when the saved public feed is unavailable or stale. DOC results display the time GDELT first saw the article. [GDELT data](https://www.gdeltproject.org/data.html) · [GDELT DOC](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)

The UK Office for Product Safety and Standards and Transport Canada publish safety and recall notices. The Gazette publishes UK company administration notices. Atlas links each notice to the issuing source. [UK product safety notices](https://www.gov.uk/product-safety-alerts-reports-recalls) · [UK Open Government Licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) · [Transport Canada recall feeds](https://recalls-rappels.canada.ca/en/rss-feeds) · [The Gazette administration notices](https://www.thegazette.co.uk/all-notices/notice?noticetypes=2410) · [The Gazette data reuse](https://www.thegazette.co.uk/all-notices/content/134)

Saved project and imported registers carry their own evidence references and documented review dates. Owners can inspect the project register's source list after signing in.

## Maps and locations

The detailed map uses OpenFreeMap's Liberty and Dark styles, © OpenMapTiles, with OpenStreetMap data © OpenStreetMap contributors. MapLibre GL JS 6.17.0 renders the map under the BSD 3-Clause license. The browser loads the library from jsDelivr and integrity-checks its stylesheet. Map areas viewed are requested from OpenFreeMap. Supplier markers are drawn locally. [OpenFreeMap](https://openfreemap.org/) · [OpenMapTiles](https://openmaptiles.org/) · [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) · [MapLibre GL JS license](https://github.com/maplibre/maplibre-gl-js/blob/v6.17.0/LICENSE.txt)

The fallback map uses public-domain Natural Earth country geometry at 1:110 million scale. [Natural Earth terms of use](https://www.naturalearthdata.com/about/terms-of-use/)

The offline gazetteer contains 34,214 GeoNames cities15000 records downloaded on 12 November 2026. Atlas packages city names, alternate names, coordinates, country and region codes, and population in geographic data files. City coordinates indicate approximate locations. GeoNames licenses its data under CC BY 4.0. [GeoNames](https://www.geonames.org/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The optional online lookup uses OpenStreetMap Nominatim. It queries city and country names at the member's request, with up to 20 places per batch, at least 1.2 seconds between requests and an in-memory cache. Members review the results before assigning locations. [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/) · [OpenStreetMap copyright](https://www.openstreetmap.org/copyright)
