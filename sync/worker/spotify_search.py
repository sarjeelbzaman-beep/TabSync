"""Spotify search helper (uses spotdl's embedded API credentials).

Usage: python spotify_search.py "<query>" [limit]
Prints a JSON array of {id,title,artist,duration,album,url}.

Earlier versions called `spotdl.utils.config.get_config()`, which raises unless
the user has run `spotdl --generate-config`. spotdl ships default anonymous
credentials in `SPOTIFY_OPTIONS`, so we use those directly and avoid the disk
config (and the on-disk cache) entirely.
"""

import json
import sys

from spotdl.utils.config import SPOTIFY_OPTIONS
from spotdl.utils.spotify import SpotifyClient


def init_client():
    SpotifyClient.init(
        client_id=SPOTIFY_OPTIONS["client_id"],
        client_secret=SPOTIFY_OPTIONS["client_secret"],
        user_auth=False,
        no_cache=True,
        headless=True,
        max_retries=3,
        use_cache_file=False,
        use_official_api=False,
    )


def main(query, limit=8):
    init_client()
    res = SpotifyClient().search(query, type="track", limit=limit)
    items = res.get("tracks", {}).get("items", []) if isinstance(res, dict) else []

    out = []
    for t in items:
        track_id = t.get("id") or t.get("track_id")
        url = (t.get("external_urls") or {}).get("spotify")
        if not url and track_id:
            url = f"https://open.spotify.com/track/{track_id}"
        out.append({
            "id": track_id,
            "title": t.get("name"),
            "artist": ", ".join(a["name"] for a in t.get("artists", []) if a.get("name")),
            "duration": int((t.get("duration_ms") or 0) // 1000),
            "album": (t.get("album") or {}).get("name"),
            "url": url,
        })
    print(json.dumps(out))


if __name__ == "__main__":
    if len(sys.argv) < 2 or not sys.argv[1].strip():
        print("usage: spotify_search.py <query> [limit]", file=sys.stderr)
        sys.exit(2)
    try:
        main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 8)
    except Exception as e:  # noqa: BLE001 - surface a clean message to the caller
        print(f"spotify search error: {e}", file=sys.stderr)
        sys.exit(1)
