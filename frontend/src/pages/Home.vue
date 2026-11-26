<script>
import { defineComponent } from "vue";
import { notify } from "../notify.js";
import { baseURL, checkFetch, getSetting } from "../app.js";
import { isLoggedIn } from "../auth-client.js";
import TabItem from "../components/TabItem.vue";

/**
 * Which dimension the library is grouped by first. `tuning` means
 * "Tuning -> Artist", `artist` means "Artist -> Tuning". Stored so the choice
 * survives reloads; tuning-first is the default because it is the most useful
 * way to browse a guitar/metal library.
 */
const GROUP_ORDER_KEY = "homeGroupOrder";

export default defineComponent({
    components: {
        TabItem,
    },

    data() {
        return {
            tabList: [],
            ready: false,
            isLoggedIn: false,
            searchQuery: "",
            setting: {},
            recentLimit: 8,
            songsterrUrl: "",
            importing: false,
            tuningFilter: "",
            collapsedGroups: {},
            groupOrder: localStorage.getItem(GROUP_ORDER_KEY) === "artist" ? "artist" : "tuning",
        };
    },

    async mounted() {
        this.isLoggedIn = await isLoggedIn();
        this.setting = getSetting();

        try {
            const res = await fetch(baseURL + "/api/tabs", { credentials: "include" });
            const data = await res.json();
            // The API can return { ok: false } without a tabs array (e.g. an
            // expired session), so guard against assigning undefined.
            this.tabList = Array.isArray(data.tabs) ? data.tabs : [];
            this.ready = true;

            await this.$nextTick();
            this.$refs.searchInput?.focus();
        } catch (error) {
            notify({
                text: error.message,
                type: "error",
            });
        }
    },

    computed: {
        filteredTabList() {
            let list = this.tabList;

            const query = this.searchQuery.trim().toLowerCase();
            if (query) {
                list = list.filter((tab) => {
                    const title = (tab.title || "").toLowerCase();
                    const artist = (tab.artist || "").toLowerCase();
                    return title.includes(query) || artist.includes(query);
                });
            }

            if (this.tuningFilter) {
                list = list.filter((tab) => (tab.tuning || "") === this.tuningFilter);
            }

            return list;
        },

        isSearching() {
            return this.searchQuery.trim().length > 0;
        },

        // Distinct tuning names present in the library, in a sensible order.
        tuningOptions() {
            const set = new Set();
            for (const tab of this.tabList) {
                if (tab.tuning) {
                    set.add(tab.tuning);
                }
            }
            return [...set].sort((a, b) => this.tuningRank(a) - this.tuningRank(b) || a.localeCompare(b));
        },

        // How many tabs live in each tuning (for the filter chips).
        tuningCounts() {
            const counts = {};
            for (const tab of this.tabList) {
                const name = tab.tuning || "Unknown tuning";
                counts[name] = (counts[name] || 0) + 1;
            }
            return counts;
        },

        artistCount() {
            const set = new Set();
            for (const tab of this.tabList) {
                const artist = (tab.artist || "").trim().toLowerCase();
                if (artist) {
                    set.add(artist);
                }
            }
            return set.size;
        },

        favoritedTabs() {
            return this.tabList.filter((tab) => tab.fav);
        },

        // Tabs the user opened most recently (tracked via lastAccessAt in KV).
        recentTabs() {
            const opened = this.tabList
                .filter((tab) => tab.lastAccessAt)
                .sort((a, b) => new Date(b.lastAccessAt).getTime() - new Date(a.lastAccessAt).getTime());
            return opened.slice(0, this.recentLimit);
        },

        // The grouped library view: primary group -> artist subgroups.
        libraryGroups() {
            return this.buildGroups(this.filteredTabList, this.groupOrder);
        },
    },

    methods: {
        handleFavToggled() {
            // Force re-render by creating a new array reference
            this.tabList = [...this.tabList];
        },

        setGroupOrder(order) {
            if (this.groupOrder === order) {
                return;
            }
            this.groupOrder = order;
            localStorage.setItem(GROUP_ORDER_KEY, order);
            // Collapse keys are namespaced per grouping, so start fresh.
            this.collapsedGroups = {};
        },

        // Order for tuning groups (common guitar/metal tunings first).
        tuningRank(name) {
            const order = [
                "Standard",
                "D# Standard",
                "D Standard",
                "C# Standard",
                "C Standard",
                "B Standard",
                "A Standard",
                "Drop D",
                "Drop C#",
                "Drop C",
                "Drop B",
                "Drop A",
                "Drop E",
                "DADGAD",
            ];
            const i = order.indexOf(name);
            return i === -1 ? 999 : i;
        },

        /**
         * Accent hue for a tuning, so each tuning gets a distinct (but
         * consistent) colour in the headers and filter chips.
         */
        tuningHue(name) {
            const key = (name || "").toLowerCase().trim();
            const map = {
                "standard": 212,
                "e standard": 212,
                "d# standard": 200,
                "eb standard": 200,
                "d standard": 190,
                "c# standard": 178,
                "db standard": 178,
                "c standard": 166,
                "b standard": 154,
                "a standard": 142,
                "drop d": 38,
                "drop c#": 33,
                "drop db": 33,
                "drop c": 27,
                "drop b": 19,
                "drop a": 13,
                "drop e": 46,
                "dadgad": 285,
                "unknown tuning": 0,
            };
            if (key in map) {
                return map[key];
            }
            let h = 0;
            for (let i = 0; i < key.length; i++) {
                h = (h * 31 + key.charCodeAt(i)) % 360;
            }
            return h;
        },

        /**
         * Group `tabs` by `primary` ("tuning" or "artist"), then by the other
         * dimension into `subgroups`. Groups are ordered by tuning rank (for
         * tuning) or alphabetically (for artist); subgroups are always
         * alphabetical.
         */
        buildGroups(tabs, primary) {
            const nameOf = (tab) => {
                if (primary === "tuning") {
                    return tab.tuning || "Unknown tuning";
                }
                return (tab.artist || "").trim() || "Unknown Artist";
            };
            const secondaryOf = (tab) => {
                if (primary === "tuning") {
                    return (tab.artist || "").trim() || "Unknown Artist";
                }
                return tab.tuning || "Unknown tuning";
            };

            const order = primary === "tuning" ? this.tuningOrder : (a, b) => a.localeCompare(b);
            const byTitle = (a, b) => (a.title || "").localeCompare(b.title || "");

            const map = new Map();
            for (const tab of tabs) {
                const name = nameOf(tab);
                const key = `${primary}:${name.toLowerCase()}`;
                if (!map.has(key)) {
                    map.set(key, { key, title: name, tabs: [] });
                }
                map.get(key).tabs.push(tab);
            }

            const groups = [...map.values()].sort((a, b) => order(a.title, b.title));
            for (const group of groups) {
                group.tabs.sort(byTitle);
                group.count = group.tabs.length;
                group.hue = primary === "tuning" ? this.tuningHue(group.title) : 214;

                const subMap = new Map();
                for (const tab of group.tabs) {
                    const name = secondaryOf(tab);
                    const key = `${group.key}|${primary === "tuning" ? "artist" : "tuning"}:${name.toLowerCase()}`;
                    if (!subMap.has(key)) {
                        subMap.set(key, { key, title: name, tabs: [] });
                    }
                    subMap.get(key).tabs.push(tab);
                }

                group.subgroups = [...subMap.values()].sort((a, b) => a.title.localeCompare(b.title));
                for (const sub of group.subgroups) {
                    sub.tabs.sort(byTitle);
                    sub.count = sub.tabs.length;
                }
            }

            return groups;
        },

        // comparator: tuning rank first, then alphabetical
        tuningOrder(a, b) {
            return this.tuningRank(a) - this.tuningRank(b) || a.localeCompare(b);
        },

        toggleGroup(key) {
            this.collapsedGroups = { ...this.collapsedGroups, [key]: !this.collapsedGroups[key] };
        },

        isCollapsed(key) {
            return !!this.collapsedGroups[key];
        },

        collapseAll(collapsed) {
            const state = {};
            if (collapsed) {
                for (const group of this.libraryGroups) {
                    state[group.key] = true;
                    for (const sub of group.subgroups || []) {
                        state[sub.key] = true;
                    }
                }
            }
            this.collapsedGroups = state;
        },

        async importFromSongsterr() {
            if (!this.songsterrUrl.trim()) {
                return;
            }
            this.importing = true;
            try {
                const res = await fetch(baseURL + "/api/import/songsterr", {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ url: this.songsterrUrl.trim() }),
                });
                await checkFetch(res);
                const data = await res.json();
                notify({
                    text: "Tab imported. Downloading Songsterr's synced audio in the background...",
                    type: "success",
                });
                this.songsterrUrl = "";
                this.$router.push(`/tab/${data.id}`);
            } catch (e) {
                notify({
                    text: e.message || "Import failed",
                    type: "error",
                });
            } finally {
                this.importing = false;
            }
        },

        async deleteTab(id, title, artist) {
            if (!confirm(`Are you sure you want to delete ${artist} - ${title}?`)) return;

            try {
                const res = await fetch(baseURL + `/api/tab/${id}`, {
                    method: "DELETE",
                    credentials: "include",
                });

                if (res.status === 200) {
                    this.tabList = this.tabList.filter((tab) => tab.id !== id);

                    notify({
                        text: "Tab deleted successfully",
                        type: "success",
                    });
                } else {
                    const data = await res.json();
                    throw new Error(data.message || "Failed to delete tab");
                }
            } catch (error) {
                notify({
                    text: error.message,
                    type: "error",
                });
            }
        },
    },
});
</script>

<template>
    <div class="home">
        <div v-if="!ready" class="home-loading text-center py-5">
            <div class="spinner-border text-secondary" role="status" aria-label="Loading">
                <span class="visually-hidden">Loading...</span>
            </div>
        </div>

        <template v-else>
            <!-- Hero: library stats + Songsterr import -->
            <header class="home-hero">
                <div class="hero-title">
                    <h1>Your Tabs</h1>
                    <div class="hero-stats">
                        <span data-testid="tab-count"><b>{{ tabList.length }}</b> tabs</span>
                        <span class="dot">•</span>
                        <span><b>{{ artistCount }}</b> artists</span>
                        <span class="dot">•</span>
                        <span><b>{{ tuningOptions.length }}</b> tunings</span>
                    </div>
                </div>

                <div class="hero-import">
                    <div class="input-group">
                        <input
                            type="text"
                            class="form-control"
                            v-model="songsterrUrl"
                            placeholder="Paste a Songsterr URL to import..."
                            aria-label="Songsterr URL"
                            @keyup.enter="importFromSongsterr"
                        />
                        <button
                            class="btn btn-primary"
                            type="button"
                            @click="importFromSongsterr"
                            :disabled="importing || !songsterrUrl.trim()"
                        >
                            {{ importing ? "Importing..." : "Import" }}
                        </button>
                    </div>
                </div>
            </header>

            <!-- Toolbar: search + grouping controls -->
            <div class="home-toolbar">
                <div class="input-group search-group">
                    <span class="input-group-text">
                        <font-awesome-icon icon="magnifying-glass" />
                    </span>
                    <input
                        type="text"
                        class="form-control search-input"
                        v-model="searchQuery"
                        placeholder="Search by title or artist..."
                        ref="searchInput"
                        aria-label="Search tabs"
                    />
                    <button
                        v-if="searchQuery"
                        class="btn clear-btn"
                        type="button"
                        @click="searchQuery = ''"
                        aria-label="Clear search"
                    >
                        <font-awesome-icon icon="xmark" />
                    </button>
                </div>

                <div class="view-controls">
                    <div class="segmented" role="group" aria-label="Group library by">
                        <button
                            type="button"
                            :class="{ active: groupOrder === 'tuning' }"
                            @click="setGroupOrder('tuning')"
                            title="Group by tuning, then artist"
                        >
                            Tuning → Artist
                        </button>
                        <button
                            type="button"
                            :class="{ active: groupOrder === 'artist' }"
                            @click="setGroupOrder('artist')"
                            title="Group by artist, then tuning"
                        >
                            Artist → Tuning
                        </button>
                    </div>

                    <div class="collapse-controls">
                        <button class="btn btn-sm btn-outline-secondary" @click="collapseAll(true)">Collapse</button>
                        <button class="btn btn-sm btn-outline-secondary" @click="collapseAll(false)">Expand</button>
                    </div>
                </div>
            </div>

            <!-- Tuning filter chips -->
            <div class="tuning-chips" v-if="tuningOptions.length > 1">
                <button
                    class="chip"
                    :class="{ active: !tuningFilter }"
                    @click="tuningFilter = ''"
                >
                    All <span class="chip-count">{{ tabList.length }}</span>
                </button>
                <button
                    v-for="t in tuningOptions"
                    :key="t"
                    class="chip"
                    :class="{ active: tuningFilter === t }"
                    :style="{ '--chip-hue': tuningHue(t) }"
                    @click="tuningFilter = tuningFilter === t ? '' : t"
                >
                    {{ t }} <span class="chip-count">{{ tuningCounts[t] }}</span>
                </button>
            </div>

            <!-- Quick access: recent + favorites, kept out of the way -->
            <details class="quick-access" v-if="recentTabs.length || favoritedTabs.length">
                <summary>
                    <span class="qa-caret">▸</span>
                    <span class="qa-title">Quick access</span>
                    <span class="qa-meta">
                        <span v-if="favoritedTabs.length">★ {{ favoritedTabs.length }} favorites</span>
                        <span v-if="recentTabs.length">🕘 {{ recentTabs.length }} recent</span>
                    </span>
                </summary>

                <div class="qa-grid">
                    <section class="box box-right qa-panel" v-if="favoritedTabs.length">
                        <h4>Favorites</h4>
                        <TabItem
                            v-for="tab in favoritedTabs"
                            :key="`fav-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </section>

                    <section class="box box-left qa-panel" v-if="recentTabs.length">
                        <h4>Recent</h4>
                        <TabItem
                            v-for="tab in recentTabs"
                            :key="`recent-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </section>
                </div>
            </details>

            <!-- Library -->
            <main class="home-col-tablist home-library">
                <!-- Flat results while searching -->
                <template v-if="isSearching">
                    <div class="flat-head" v-if="filteredTabList.length">
                        {{ filteredTabList.length }} result{{ filteredTabList.length === 1 ? "" : "s" }} for
                        "{{ searchQuery }}"
                    </div>

                    <div class="flat-list">
                        <TabItem
                            v-for="tab in filteredTabList"
                            :key="tab.id"
                            :tab="tab"
                            :show-artist="true"
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </div>

                    <div v-if="filteredTabList.length === 0" class="empty-state text-center py-5">
                        <p class="text-muted">No tabs found for "{{ searchQuery }}"</p>
                        <button class="btn btn-sm btn-outline-secondary" @click="searchQuery = ''">
                            Clear search
                        </button>
                    </div>
                </template>

                <!-- Grouped library: tuning -> artist (or artist -> tuning) -->
                <template v-else>
                    <section
                        v-for="group in libraryGroups"
                        :key="group.key"
                        class="tuning-section"
                        :style="{ '--tuning-hue': group.hue }"
                    >
                        <header
                            class="tuning-header"
                            @click="toggleGroup(group.key)"
                            @keyup.enter="toggleGroup(group.key)"
                            role="button"
                            tabindex="0"
                        >
                            <span class="caret">{{ isCollapsed(group.key) ? "▸" : "▾" }}</span>
                            <span class="tuning-name">{{ group.title }}</span>
                            <span class="count-pill">{{ group.count }}</span>
                        </header>

                        <div v-show="!isCollapsed(group.key)" class="tuning-body">
                            <div v-for="sub in group.subgroups" :key="sub.key" class="artist-block">
                                <h5
                                    class="artist-header"
                                    @click="toggleGroup(sub.key)"
                                    @keyup.enter="toggleGroup(sub.key)"
                                    role="button"
                                    tabindex="0"
                                >
                                    <span class="caret">{{ isCollapsed(sub.key) ? "▸" : "▾" }}</span>
                                    <span class="artist-name">{{ sub.title }}</span>
                                    <span class="count-pill subtle">{{ sub.count }}</span>
                                </h5>

                                <div v-show="!isCollapsed(sub.key)" class="artist-body">
                                    <TabItem
                                        v-for="tab in sub.tabs"
                                        :key="tab.id"
                                        :tab="tab"
                                        :show-artist="false"
                                        :show-tuning="false"
                                        @delete="deleteTab"
                                        @favToggled="handleFavToggled"
                                    />
                                </div>
                            </div>
                        </div>
                    </section>

                    <div v-if="libraryGroups.length === 0" class="empty-state text-center py-5">
                        <p class="text-muted">No tabs yet. Paste a Songsterr URL above to import one.</p>
                    </div>
                </template>
            </main>
        </template>
    </div>
</template>

<style scoped lang="scss">
@import "../styles/vars.scss";

.home {
    max-width: 1080px;
    margin: 0 auto;
    padding: 0 18px 90px;
}

.home-loading {
    color: $color2-dark;
}

/* ---------------- Hero ---------------- */
.home-hero {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    padding: 26px 2px 20px;

    h1 {
        margin: 0;
        font-size: 2.1rem;
        font-weight: 700;
        letter-spacing: -0.02em;
        line-height: 1.1;
    }

    .hero-stats {
        margin-top: 8px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        color: $color2-dark;
        font-size: 0.9rem;

        b {
            color: inherit;
            font-weight: 600;
        }

        .dot {
            opacity: 0.5;
        }
    }

    .hero-import {
        flex: 1 1 360px;
        max-width: 520px;
    }
}

/* ---------------- Toolbar ---------------- */
.home-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    margin-bottom: 16px;

    .search-group {
        flex: 1 1 320px;

        .input-group-text {
            color: $color2-dark;
        }

        .search-input:focus {
            box-shadow: none;
        }

        .clear-btn {
            border: var(--bs-border-width) solid var(--bs-border-color);
            border-left: 0;
            color: $color2-dark;

            &:hover {
                color: inherit;
            }
        }
    }

    .view-controls {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
    }

    .collapse-controls {
        display: flex;
        gap: 6px;
    }
}

.segmented {
    display: inline-flex;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 999px;
    overflow: hidden;

    button {
        background: transparent;
        border: none;
        color: $color2-dark;
        font-size: 0.8rem;
        padding: 6px 13px;
        cursor: pointer;
        transition: background 0.15s, color 0.15s;

        &:hover:not(.active) {
            background: rgba(128, 128, 128, 0.14);
            color: inherit;
        }

        &.active {
            background: rgba(128, 128, 128, 0.28);
            color: inherit;
            font-weight: 600;
        }
    }
}

/* ---------------- Tuning filter chips ---------------- */
.tuning-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 22px;

    .chip {
        --chip-hue: 214;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        background: hsl(var(--chip-hue) 55% 55% / 0.12);
        border: 1px solid hsl(var(--chip-hue) 55% 60% / 0.32);
        color: hsl(var(--chip-hue) 60% 72%);
        border-radius: 999px;
        padding: 4px 13px;
        font-size: 0.82rem;
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s, color 0.15s;

        &:hover {
            background: hsl(var(--chip-hue) 55% 55% / 0.22);
        }

        &.active {
            background: hsl(var(--chip-hue) 58% 48%);
            border-color: hsl(var(--chip-hue) 58% 48%);
            color: #fff;
        }

        .chip-count {
            font-size: 0.9em;
            opacity: 0.75;
        }
    }
}

/* ---------------- Quick access (recent / favorites) ---------------- */
.quick-access {
    border: 1px solid rgba(128, 128, 128, 0.18);
    border-radius: 12px;
    background: rgba(128, 128, 128, 0.05);
    margin-bottom: 24px;

    > summary {
        list-style: none;
        cursor: pointer;
        user-select: none;
        padding: 10px 16px;
        display: flex;
        align-items: center;
        gap: 10px;
        color: $color2-dark;
        font-size: 0.85rem;

        &::-webkit-details-marker {
            display: none;
        }

        .qa-caret {
            transition: transform 0.15s;
            font-size: 0.8em;
        }

        .qa-title {
            font-weight: 600;
            color: inherit;
        }

        .qa-meta {
            display: flex;
            gap: 14px;
            margin-left: auto;
            opacity: 0.85;
        }
    }

    &[open] > summary {
        border-bottom: 1px solid rgba(128, 128, 128, 0.18);

        .qa-caret {
            transform: rotate(90deg);
        }
    }

    .qa-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 18px;
        padding: 14px 16px 18px;
    }

    .qa-panel {
        h4 {
            font-size: 0.72rem;
            text-transform: uppercase;
            letter-spacing: 0.09em;
            color: $color2-dark;
            margin: 0 0 6px 2px;
        }
    }
}

/* ---------------- Library ---------------- */
.home-library {
    min-height: 120px;
}

.tuning-section {
    --tuning-hue: 214;
    margin-bottom: 14px;
    border: 1px solid rgba(128, 128, 128, 0.16);
    border-left: 3px solid hsl(var(--tuning-hue) 58% 55%);
    border-radius: 10px;
    background: rgba(128, 128, 128, 0.035);
    overflow: hidden;

    .tuning-header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 16px;
        cursor: pointer;
        user-select: none;

        &:hover {
            background: rgba(128, 128, 128, 0.06);
        }

        .caret {
            width: 12px;
            font-size: 0.8em;
            color: hsl(var(--tuning-hue) 60% 66%);
        }

        .tuning-name {
            font-weight: 600;
            font-size: 1.02rem;
            color: hsl(var(--tuning-hue) 55% 76%);
        }

        .count-pill {
            margin-left: auto;
            font-size: 0.72rem;
            padding: 2px 10px;
            border-radius: 999px;
            background: hsl(var(--tuning-hue) 55% 55% / 0.16);
            color: hsl(var(--tuning-hue) 55% 76%);
        }
    }

    .tuning-body {
        padding: 0 8px 10px;
    }

    .artist-block {
        & + .artist-block {
            margin-top: 4px;
        }

        .artist-header {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 4px 6px 2px;
            padding: 5px 8px;
            border-radius: 6px;
            font-size: 0.78rem;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.07em;
            color: $color2-dark;
            cursor: pointer;
            user-select: none;

            &:hover {
                background: rgba(128, 128, 128, 0.08);
            }

            .caret {
                width: 10px;
                font-size: 0.9em;
                opacity: 0.7;
            }

            .count-pill.subtle {
                margin-left: 4px;
                font-size: 0.85em;
                padding: 0 8px;
                border-radius: 999px;
                border: 1px solid rgba(128, 128, 128, 0.3);
                opacity: 0.8;
                font-weight: 400;
            }
        }

        .artist-body {
            padding: 0 2px;
        }
    }
}

/* ---------------- Flat search results ---------------- */
.flat-head {
    color: $color2-dark;
    font-size: 0.85rem;
    margin: 0 2px 8px;
}

.empty-state {
    color: $color2-dark;
}

/* Rows inside the library read better with a rounded hover */
.home-library :deep(.tab-item) {
    border-radius: 8px;

    &:hover {
        background-color: rgba(128, 128, 128, 0.08);
    }
}

.quick-access :deep(.tab-item) {
    border-radius: 8px;

    &:hover {
        background-color: rgba(128, 128, 128, 0.08);
    }
}

@media (max-width: 768px) {
    .home {
        padding-bottom: 60px;
    }

    .home-hero h1 {
        font-size: 1.7rem;
    }

    .home-toolbar .view-controls {
        width: 100%;
        justify-content: space-between;
    }
}
</style>
