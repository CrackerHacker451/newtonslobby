"""Responsive discovery smoke test. Serve only local assets and deterministic fixtures."""
from pathlib import Path
from shutil import which
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'previews'
OUT.mkdir(exist_ok=True)
FIXTURES = [
    dict(name=title, start='2027-01-12T04:00:00Z', end='2027-01-13T06:00:00Z',
         city=place, website='https://sample.devfolio.co/', teamSize='2–4',
         summary='Student teams build a campus tool and present a working prototype.',
         guide='Test the demo on a second device and rehearse the handoff.',
         closes=deadline)
    for title, place, deadline in [
        ('Innerve 11.0', 'Pune, Maharashtra', '2027-01-02T18:29:00Z'),
        ('Campus Innovation Challenge', 'Bengaluru', '2027-01-04T12:30:00Z'),
        ("Students’ Build Weekend", 'Chennai', None),
        ('Open Hardware Sprint', 'Mumbai', '2027-01-01T12:30:00Z'),
    ]
]

def route(request):
    url = request.request.url
    if url.startswith('https://raw.githubusercontent.com/'):
        request.fulfill(json=FIXTURES, headers={'access-control-allow-origin':'*'})
    elif url.startswith('https://hackathons.hackclub.com/api/'):
        request.fulfill(json=[], headers={'access-control-allow-origin':'*'})
    elif url.startswith('https://test.local/') and url[19:] in {
        'index.html','campus.css','companion.css','hackathons.css','assets/newsreader.woff2'
    }:
        request.fulfill(path=ROOT / url[19:])
    else:
        request.abort()

def check(browser,width):
    page = browser.new_page(viewport={'width':width,'height':960}, reduced_motion='reduce')
    page.set_default_timeout(6000)
    page.route('**/*',route)
    page.add_init_script('Date.now=()=>Date.parse("2027-01-02T01:00:00Z");')
    page.on('pageerror',lambda error:print(error))
    try:
        page.goto('https://test.local/index.html#hackathons')
        spotlight = page.locator('#news-spotlight')
        expect(spotlight).to_contain_text('Innerve 11.0')
        expect(spotlight).to_be_visible()
        page.evaluate('document.fonts.ready')
        page.screenshot(path=OUT/f'events-{width}.png')
        def fits():
            assert page.locator('#section-hackathons').evaluate(
                'el => el.scrollWidth <= el.clientWidth + 1'), f'Content overflows at {width}px'
        fits()
        if width <= 620:
            toggle = page.locator('#hx-filters')
            toggle.click()
            expect(page.locator('#news-filter-mode')).to_be_visible()
            page.locator('#news-filter-mode').select_option('in-person')
            expect(toggle).to_have_text('Filters (1)')
            fits()
            page.locator('#news-filter-mode').select_option('all')
            toggle.click()
        expect(page.locator('#santa-spiderman-widget')).not_to_be_visible()
        spotlight.locator('.hx-save').click()
        page.locator('[data-view="saved"]').click()
        expect(page.locator('.hx-card')).to_have_count(1)
        page.locator('.hx-card [data-action="guide"]').click()
        expect(page.locator('#hx-guide-heading')).to_be_focused()
        page.screenshot(path=OUT/f'guide-{width}.png')
        fits()
        page.keyboard.press('Escape')
        expect(page.locator('#hackathons-main-view')).to_be_visible()
        page.locator('[data-view="soon"]').click()
        expect(page.locator('.hx-card')).not_to_have_count(0)
        page.locator('#news-search').fill('qwertzzzz')
        page.locator('.hx-empty button').click()
        expect(spotlight).to_be_visible()
        page.reload()
        expect(spotlight.locator('.hx-save')).to_have_attribute('aria-pressed','true')
        print(f'Passed at {width}px')
    except Exception:
        page.screenshot(path=OUT/f'failure-{width}.png')
        raise
    finally:
        page.close()

with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=which('google-chrome') or which('chromium'))
    for width in [1360,390,320]:
        check(browser,width)
    browser.close()
