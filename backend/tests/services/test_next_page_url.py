"""Paging links are re-addressed to the caller's own base URL.

HAPI writes `next` links with its advertised public address; from inside the
compose network that address may be unreachable (found live on a server whose
containers cannot reach its own public name). Followed as given, paging hangs
after the first page.
"""

from services.hapi_fhir_client import next_page_url

BASE = "http://hapi-fhir:8080/fhir"


def _bundle(url):
    return {"link": [{"relation": "self", "url": "http://x/fhir/Patient"},
                     {"relation": "next", "url": url}]}


def test_public_link_is_sent_to_the_internal_base():
    link = "https://public.example.org/fhir/R4?_getpages=abc&_getpagesoffset=50&_count=50"
    assert next_page_url(_bundle(link), BASE) == f"{BASE}?_getpages=abc&_getpagesoffset=50&_count=50"


def test_trailing_slash_on_base_is_ignored():
    assert next_page_url(_bundle("http://h/fhir?_getpages=a"), BASE + "/") == f"{BASE}?_getpages=a"


def test_no_next_link_means_no_more_pages():
    assert next_page_url({"link": [{"relation": "self", "url": "http://h/fhir/Patient"}]}, BASE) is None
    assert next_page_url({}, BASE) is None
    assert next_page_url({"link": None}, BASE) is None


def test_link_without_a_query_is_not_followed():
    assert next_page_url(_bundle("http://h/fhir"), BASE) is None
