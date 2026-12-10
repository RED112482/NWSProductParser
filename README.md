# NWS Product Parser

Experimental browser-based research tool for historical National Weather Service text products. Search by AWIPS ID, UTC date range, optional forecaster aliases and keywords. AFD signature parsing is heuristic.

## Windows quick start

1. Install Python 3.11 or 3.12 from https://www.python.org/downloads/ (include the Python launcher).
2. Download this repository using Code > Download ZIP and extract it.
3. Double-click Start_Windows.bat. The launcher installs dependencies in a local virtual environment and opens the Streamlit interface. If the browser does not open, visit http://localhost:8501.
4. Keep the terminal open while using the application.

## Linux / macOS or manual installation

    python3 -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python -m streamlit run app.py --server.address 127.0.0.1

## Example

Select AFD, enter MOB, choose a recent seven-day UTC interval, enter a surname or comma-separated aliases, then select Search archive. Use Signature only for recognized section credits or Anywhere in product for general text matching. View the full text and export CSV or JSON. A blank name returns all products matching the optional keyword.

## Notes

- Searches are limited to approximately one year per request; start with seven days.
- Weekly archive requests are cached locally under cache/. Select Refresh cached data to bypass the cache.
- Date ranges are UTC. Missing products, unrecognized signatures and failed requests are possible. Failed ranges are shown in the GUI.
- The signature parser only recognizes common section labels near the end of AFDs; office-specific formats and unsigned discussions may be missed. Keyword filtering applies to the entire product, not individual sections.
- Exact duplicate product text is suppressed within a search; carried-over sections and corrected/reissued products are not independently deduplicated. Matches are not a measure of forecaster performance.
- Non-AFD products should generally use Anywhere in product.
- The software is experimental and has not been validated for operational decisions.

## Sources and acknowledgment

Data: Iowa Environmental Mesonet NWS text archives: https://mesonet.agron.iastate.edu/nws/text.php

Inspired by Eric Allen's Forecast Search Wizard (GPL-3.0), https://github.com/allenea/Forecast_Search_Wizard and https://doi.org/10.5281/zenodo.3542411. This is a separate implementation using the public IEM retrieval service, not a bundled copy of the original wizard. Consult upstream licensing before incorporating its source code.
