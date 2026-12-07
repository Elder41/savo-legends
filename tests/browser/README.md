# Browser tests

Playwright tests with a mocked Worker and a mocked Klever Wallet SDK. No real KLV is moved.

    pip install playwright && playwright install chromium
    python3 tests/browser/shop_ui.py .
    python3 tests/browser/klv_market_ui.py .
