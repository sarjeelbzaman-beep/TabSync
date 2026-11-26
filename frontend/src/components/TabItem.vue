<script>
import { defineComponent } from "vue";
import { notify } from "../notify.js";
import { baseURL } from "../app.js";

export default defineComponent({
    props: {
        tab: {
            type: Object,
            required: true,
        },
        showArtist: {
            type: Boolean,
            default: true,
        },
        // Hide the tuning badge when the row already lives in a tuning group.
        showTuning: {
            type: Boolean,
            default: true,
        },
    },

    emits: ["delete", "favToggled"],

    methods: {
        handleEdit() {
            this.$router.push(`/tab/${this.tab.id}/edit/info`);
        },

        handleDelete() {
            this.$emit("delete", this.tab.id, this.tab.title, this.tab.artist);
        },

        async toggleFav() {
            const newFavStatus = !this.tab.fav;

            try {
                const res = await fetch(baseURL + `/api/tab/${this.tab.id}/fav`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        fav: newFavStatus,
                    }),
                });

                if (res.status === 200) {
                    this.tab.fav = newFavStatus;
                    this.$emit("favToggled");
                } else {
                    const data = await res.json();
                    throw new Error(data.message || "Failed to update favorite status");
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
    <div class="tab-item rounded">
        <button
            class="fav-btn"
            @click="toggleFav"
            :class='{ "fav-active": tab.fav }'
            :aria-label='tab.fav ? "Remove from favorites" : "Add to favorites"'
            :title='tab.fav ? "Remove from favorites" : "Add to favorites"'
        >
            <font-awesome-icon
                :icon='tab.fav ? "star" : ["far", "star"]'
            />
        </button>

        <router-link class="info" :to="`/tab/${tab.id}`">
            <div class="title">{{ tab.title }}</div>
            <div class="meta">
                <span class="artist" v-if="showArtist && tab.artist">{{ tab.artist }}</span>
                <span class="tuning" v-if="showTuning && tab.tuning">{{ tab.tuning }}</span>
            </div>
        </router-link>

        <div class="action-buttons" role="group" aria-label="Tab actions">
            <button class="action-btn" @click="handleEdit" aria-label="Edit" title="Edit">
                <font-awesome-icon icon="pen" />
            </button>
            <button class="action-btn danger" @click="handleDelete" aria-label="Delete" title="Delete">
                <font-awesome-icon icon="trash" />
            </button>
        </div>
    </div>
</template>

<style scoped lang="scss">
@import "../styles/vars.scss";

.tab-item {
    display: flex;
    transition: background-color 0.1s;
    padding: 9px 10px;

    &:hover {
        background-color: rgba(128, 128, 128, 0.08);

        .action-buttons {
            opacity: 1;
        }
    }

    .fav-btn {
        background: none;
        border: none;
        font-size: 14px;
        color: #9e9e9e;
        cursor: pointer;
        padding: 0;
        margin-right: 12px;
        align-self: center;
        transition: color 0.2s;

        &:hover {
            color: #ffa500;
        }

        &.fav-active {
            color: #ffa500;
        }
    }

    .info {
        flex-grow: 1;
        display: flex;
        flex-direction: column;
        justify-content: center;
        min-width: 0;

        .title {
            font-size: 15px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .meta {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }

        .artist {
            font-size: 12.5px;
            color: $color2-dark;
        }

        .tuning {
            font-size: 11px;
            line-height: 1.4;
            padding: 1px 7px;
            border-radius: 10px;
            border: 1px solid rgba(128, 128, 128, 0.4);
            color: $color2-dark;
            white-space: nowrap;
        }
    }

    .action-buttons {
        display: flex;
        gap: 2px;
        align-self: center;
        opacity: 0.35;
        transition: opacity 0.15s;

        .action-btn {
            background: transparent;
            border: none;
            color: $color2-dark;
            padding: 6px 8px;
            border-radius: 6px;
            cursor: pointer;
            font-size: 13px;
            line-height: 1;
            transition: background 0.12s, color 0.12s;

            &:hover {
                background: rgba(128, 128, 128, 0.18);
                color: inherit;
            }

            &.danger:hover {
                background: rgba(229, 77, 66, 0.18);
                color: #e5675c;
            }
        }
    }
}
</style>
