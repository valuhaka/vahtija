"""Polite HTTP client shared by all adapters.

Rules from docs/stack.md, section 3:
- respect robots.txt,
- at most 1 request per second per host,
- identify the bot with a contact address in the User-Agent.

Many organisations publish on a vendor's shared cloud (Dynasty on
``*.oncloudos.com``, CloudNC on ``*.cloudnc.fi``): different hosts, most likely
the same servers. When several sites are collected at once (``--jobs``), the
hosts of one such cloud together get at most ``SHARED_CLOUDS[cloud]``
requests a second, on top of each host's one a second.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from importlib.metadata import PackageNotFoundError, version
from urllib.parse import urlsplit

import httpx

log = logging.getLogger(__name__)

try:
    # The release number lives in pyproject.toml only (see site/src/version.ts).
    VERSION = version("vahtija-pipeline")
except PackageNotFoundError:  # run from a checkout that was never installed
    VERSION = "0"

USER_AGENT_TEMPLATE = f"VahtijaBot/{VERSION} (+mailto:{{contact}})"

# The crawler's names before the project became Vahtija. A robots.txt group
# written for one of them still applies to us, so a site that shut out
# VahtiBot is not collected again under the new name.
FORMER_AGENT_TOKENS = ("vahtibot",)


# Requests a second for all the hosts of one shared cloud together.
SHARED_CLOUDS: dict[str, float] = {"oncloudos.com": 4.0, "cloudnc.fi": 4.0}


def cloud_of(host: str, clouds: dict[str, float] = SHARED_CLOUDS) -> str | None:
    """The shared cloud ``host`` is on, or None for a site of its own."""
    host = host.lower().split(":", 1)[0]
    return next((c for c in clouds if host == c or host.endswith("." + c)), None)


class Pacer:
    """Spaces requests: one a host every ``min_interval`` seconds, and at most
    ``clouds[cloud]`` a second across all the hosts of a shared cloud.

    Thread safe: the collect jobs share one, so the limits hold however many
    sites run at once. Each request reserves the next free slot under a lock
    and sleeps until it, so waiting threads do not race for the same slot."""

    def __init__(
        self,
        min_interval: float = 1.0,
        *,
        clouds: dict[str, float] = SHARED_CLOUDS,
        sleep=time.sleep,
        clock=time.monotonic,
    ) -> None:
        self.min_interval = min_interval
        self.clouds = clouds
        self._sleep = sleep
        self._clock = clock
        self._lock = threading.Lock()
        self._next_host: dict[str, float] = {}
        self._next_cloud: dict[str, float] = {}

    def wait(self, host: str) -> None:
        host = host.lower()
        cloud = cloud_of(host, self.clouds)
        with self._lock:
            now = self._clock()
            start = max(now, self._next_host.get(host, now))
            if cloud is not None:
                start = max(start, self._next_cloud.get(cloud, now))
                self._next_cloud[cloud] = start + 1.0 / self.clouds[cloud]
            self._next_host[host] = start + self.min_interval
        if start > now:
            self._sleep(start - now)


class RobotsDisallowed(Exception):
    """The site's robots.txt does not let VahtijaBot fetch this URL."""

    def __init__(self, url: str, rule: str | None = None) -> None:
        self.url = url
        self.rule = rule
        msg = f"robots.txt disallows {url}"
        if rule:
            msg += f" (rule: {rule!r})"
        super().__init__(msg)


class MissingDocument(httpx.HTTPStatusError):
    """The server says the URL does not exist (404) or is gone (410).

    A subclass of ``httpx.HTTPStatusError``, so code that catches that keeps
    working; adapters catch this one to skip a withdrawn or not yet published
    file without failing the whole meeting."""


class Robots:
    """Minimal robots.txt matcher with ``*`` and ``$`` wildcards.

    The standard library's robotparser does not support wildcards in every
    Python version, and CloudNC sites use them (``Disallow: /fi-FI/rss/*``).
    Longest matching rule wins; Allow wins a tie.
    """

    def __init__(self, text: str, agent: str) -> None:
        groups: list[tuple[list[str], list[tuple[bool, str]]]] = []
        agents: list[str] = []
        rules: list[tuple[bool, str]] = []
        in_rules = False
        for raw in text.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            field, value = (x.strip() for x in line.split(":", 1))
            field = field.lower()
            if field == "user-agent":
                if in_rules:
                    groups.append((agents, rules))
                    agents, rules, in_rules = [], [], False
                agents.append(value.lower())
            elif field in ("allow", "disallow"):
                in_rules = True
                if value:
                    rules.append((field == "allow", value))
        if agents:
            groups.append((agents, rules))
        tokens = (agent.split("/")[0].lower(), *FORMER_AGENT_TOKENS)
        mine = [r for a, r in groups if any(x != "*" and any(x in t for t in tokens) for x in a)]
        if not mine:
            mine = [r for a, r in groups if "*" in a]
        self.rules = [rule for rs in mine for rule in rs]

    @staticmethod
    def _match(pattern: str, path: str) -> bool:
        regex = re.escape(pattern).replace(r"\*", ".*")
        if regex.endswith(r"\$"):
            regex = regex[:-2] + "$"
        return re.match(regex, path) is not None

    def _best(self, path: str) -> tuple[int, bool, str] | None:
        best: tuple[int, bool, str] | None = None
        for allow, pattern in self.rules:
            if self._match(pattern, path):
                cand = (len(pattern), allow, pattern)
                if best is None or cand[:2] > best[:2]:
                    best = cand
        return best

    def can_fetch(self, path: str) -> bool:
        best = self._best(path)
        return True if best is None else best[1]

    def blocking_rule(self, path: str) -> str | None:
        """The Disallow pattern that blocks ``path``, or None if allowed."""
        best = self._best(path)
        return None if best is None or best[1] else f"Disallow: {best[2]}"


MAX_RETRY_AFTER = 120.0


def retry_after(resp: httpx.Response) -> float:
    """Seconds the server asks us to wait (a numeric ``Retry-After``), capped
    at MAX_RETRY_AFTER; 0 when it does not say."""
    try:
        return min(MAX_RETRY_AFTER, max(0.0, float(resp.headers.get("retry-after", ""))))
    except ValueError:
        return 0.0


class PoliteClient:
    def __init__(
        self,
        contact: str,
        *,
        min_interval: float = 1.0,
        timeout: float = 60.0,
        max_retries: int = 4,
        robots_timeout: float = 10.0,
        transport: httpx.BaseTransport | None = None,
        pacer: Pacer | None = None,
        sleep=time.sleep,
        clock=time.monotonic,
    ) -> None:
        """``pacer`` spaces the requests; pass one shared ``Pacer`` to clients
        used at the same time, so the per-host and shared-cloud limits hold
        across them. Without one the client gets its own."""
        if not contact or "@" not in contact:
            raise ValueError(
                "A contact email is required for the User-Agent "
                "(set VAHTI_CONTACT or pass --contact)."
            )
        self.user_agent = USER_AGENT_TEMPLATE.format(contact=contact)
        self.min_interval = min_interval
        self.max_retries = max_retries
        self.robots_timeout = robots_timeout
        self._sleep = sleep
        self._pacer = pacer or Pacer(min_interval, sleep=sleep, clock=clock)
        self._robots: dict[str, Robots] = {}
        self._client = httpx.Client(
            headers={"User-Agent": self.user_agent},
            timeout=timeout,
            follow_redirects=True,
            transport=transport,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> PoliteClient:
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- internals ---------------------------------------------------------

    def _throttle(self, host: str) -> None:
        self._pacer.wait(host)

    def _raw_get(self, url: str) -> httpx.Response:
        """GET with retries on 429, 5xx and network errors. The retries are
        logged only with -v; if the last one fails too, the caller says so
        in one line."""
        host = urlsplit(url).netloc
        attempt = 0
        while True:
            self._throttle(host)
            wait = min(60.0, 2.0 ** (attempt + 1))
            try:
                resp = self._client.get(url)
            except httpx.TransportError as exc:
                if attempt >= self.max_retries:
                    raise
                log.debug("GET %s failed (%s), retrying", url, exc)
            else:
                if resp.status_code not in (429, 500, 502, 503, 504):
                    return resp
                if attempt >= self.max_retries:
                    return resp
                wait = max(wait, retry_after(resp))
                log.debug("GET %s -> %s, retrying in %.0f s", url, resp.status_code, wait)
            attempt += 1
            self._sleep(wait)

    def _robots_for(self, url: str) -> Robots:
        parts = urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        rp = self._robots.get(origin)
        if rp is None:
            rp = Robots(self._robots_text(origin), self.user_agent)
            self._robots[origin] = rp
        return rp

    def _robots_text(self, origin: str) -> str:
        """The origin's robots.txt, or "" (everything allowed) when there is
        none. Some servers never answer for a file they do not have
        (tulospalvelu.vaalit.fi lets the request time out instead of saying
        404), so robots.txt gets a short timeout and one try; no answer
        counts as no robots.txt, as a 4xx does."""
        url = origin + "/robots.txt"
        self._throttle(urlsplit(url).netloc)
        try:
            resp = self._client.get(url, timeout=self.robots_timeout)
        except httpx.TransportError as exc:
            log.info("No answer for %s (%s); treating it as no robots.txt", url, exc)
            return ""
        if resp.status_code >= 500:
            log.info("%s -> %s; treating it as no robots.txt", url, resp.status_code)
            return ""
        return "" if resp.status_code >= 400 else resp.text

    # -- public ------------------------------------------------------------

    def get(self, url: str) -> httpx.Response:
        parts = urlsplit(url)
        path = parts.path + ("?" + parts.query if parts.query else "")
        rule = self._robots_for(url).blocking_rule(path or "/")
        if rule:
            raise RobotsDisallowed(url, rule)
        resp = self._raw_get(url)
        if resp.status_code in (404, 410):
            raise MissingDocument(
                f"{resp.status_code} {resp.reason_phrase} for url {url!r}",
                request=resp.request,
                response=resp,
            )
        resp.raise_for_status()
        return resp
