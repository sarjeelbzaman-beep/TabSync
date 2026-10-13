"""Spotify search helper (uses spotdl's embedded credentials).

Usage: python spotify_search.py "<query>" [limit]
Prints a JSON array of {id,title,artist,duration,album,url}.
"""

import json
import sys

from spotdl.utils.config import get_config
from spotdl.utils.spotify import SpotifyClient


def main(query, limit=8):
    cfg = get_config()
    SpotifyClient.init(
        client_id=cfg["client_id"],
        client_secret=cfg["client_secret"],
        user_auth=False,
        no_cache=False,
        headless=True,
        max_retries=cfg.get("max_retries", 3),
        use_cache_file=False,
        use_official_api=False,
    )
    res = SpotifyClient().search(query, type="track", limit=limit)
    items = res.get("tracks", {}).get("items", []) if isinstance(res, dict) else []
    out = []
    for t in items:
        out.append({
            "id": t.get("id"),
            "title": t.get("name"),
            "artist": ", ".join(a["name"] for a in t.get("artists", [])),
            "duration": int((t.get("duration_ms") or 0) // 1000),
            "album": (t.get("album") or {}).get("name"),
            "url": (t.get("external_urls") or {}).get("spotify"),
        })
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 8)
