<script lang="ts">
import { defineComponent } from "vue";
import { SettingSchema } from "../zod.ts";
import { baseURL, checkFetch, generalError, getSetting, successMessage } from "../app.js";
import { ScrollMode } from "@coderline/alphatab";

export default defineComponent({
    computed: {
        ScrollMode() {
            return ScrollMode;
        },
    },
    data() {
        return {
            setting: {
                scoreColor: "",
                noteColor: "",
                cursor: "",
                scoreStyle: "",
                groupByArtist: false,
                showKeySignature: false,
                showSyncOffset: true,
                scrollMode: "",
                scale: 1,
                toolbarAutoHide: false,
                preferredInstrument: "none",
                guitarSoundFont: "",
                guitarProgram: 30,
                groupByTuning: false,
            },
            soundFonts: [],
            isProcessing: false,
        };
    },
    mounted() {
        this.setting = getSetting();
        this.loadSoundFonts();
    },
    methods: {
        /**
         * List the user-supplied SoundFonts available in data/soundfonts/.
         */
        async loadSoundFonts() {
            try {
                const res = await fetch(baseURL + "/api/soundfonts", {
                    credentials: "include",
                });
                await checkFetch(res);
                const data = await res.json();
                this.soundFonts = data.files || [];
            } catch (e) {
                // Non-fatal: the built-in soundfont is always available.
                console.warn("Failed to list soundfonts:", e);
            }
        },
        /**
         * Load the setting from the server
         */
        async loadFromServer() {
            const ok = window.confirm("This will overwrite your local settings. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const res = await fetch(baseURL + `/api/settings`, {
                    credentials: "include",
                });
                await checkFetch(res);
                const data = await res.json();
                const serverSetting = data.setting || {};
                const parsed = SettingSchema.parse(serverSetting);
                this.setting = parsed;
                localStorage.setItem("userSetting", JSON.stringify(parsed));
                successMessage("Settings loaded from server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        /**
         * Save the current setting to the server.
         */
        async saveToServer() {
            const ok = window.confirm("This will overwrite the settings stored on the server. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const parsedSetting = SettingSchema.parse(this.setting);
                const res = await fetch(baseURL + `/api/settings`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify(parsedSetting),
                });
                await checkFetch(res);
                successMessage("Settings saved to server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        /**
         * Reset local/client settings to default values
         */
        async resetToDefault() {
            const ok = window.confirm("Are you sure you want to reset your local settings? This will not affect the settings stored on the server.");
            if (!ok) {
                return;
            }

            try {
                const defaults = SettingSchema.parse({});
                this.setting = defaults;
                localStorage.setItem("userSetting", JSON.stringify(defaults));
                successMessage("Reset to default settings successfully");
            } catch (e) {
                generalError(e);
            }
        },
    },
    watch: {
        setting: {
            handler(newSetting) {
                const parsedSetting = SettingSchema.parse(newSetting);
                localStorage.setItem("userSetting", JSON.stringify(parsedSetting));
            },
            deep: true,
        },
    },
});
</script>

<template>
    <div class="container my-container">
        <h1 class="mb-3">Settings</h1>

        <h2 class="mt-4 mb-4">Tab Player</h2>

        <!--     scoreStyle: z.enum(["tab", "score-tab", "score"]).default("tab"), -->
        <div class="mb-3">
            <label for="scoreStyle" class="form-label">Style</label>
            <select id="scoreStyle" class="form-select" v-model="setting.scoreStyle">
                <option value="tab">Tab</option>
                <option value="score">Score</option>
                <option value="score-tab">Tab + Score</option>
                <option value="horizontal-tab">Horizontal Tab</option>
            </select>
        </div>

        <!-- Score Color Dropdown -->
        <div class="mb-3">
            <label for="scoreColor" class="form-label">Tab/Score Color</label>
            <select id="scoreColor" class="form-select" v-model="setting.scoreColor">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
            </select>
        </div>

        <!-- Preferred Instrument -->
        <div class="mb-3">
            <label for="preferredInstrument" class="form-label">Preferred Instrument</label>
            <select id="preferredInstrument" class="form-select" v-model="setting.preferredInstrument">
                <option value="none">None</option>
                <option value="bass">Bass</option>
                <option value="guitar">Guitar</option>
            </select>
        </div>

        <!-- Guitar Tone (SoundFont) -->
        <div class="mb-3">
            <label for="guitarSoundFont" class="form-label">Guitar Tone (SoundFont)</label>
            <select id="guitarSoundFont" class="form-select" v-model="setting.guitarSoundFont">
                <option value="">Built-in (default)</option>
                <option v-for="f in soundFonts" :key="f.name" :value="f.name">{{ f.name }}</option>
            </select>
            <div class="form-text">
                Extra SoundFonts go in <code>data/soundfonts/</code> (drop-in, git-ignored) as <code>.sf2</code>/<code>.sf3</code>.
                The file is layered on top of the built-in soundfont, and distorted/overdriven guitar tracks are
                re-pointed at the program below, so only the guitars change.
            </div>
        </div>

        <div class="mb-3" v-if="setting.guitarSoundFont">
            <label for="guitarProgram" class="form-label">Metal guitar MIDI program</label>
            <select id="guitarProgram" class="form-select" v-model.number="setting.guitarProgram">
                <option :value="29">29 - Overdriven Guitar</option>
                <option :value="30">30 - Distortion Guitar</option>
                <option :value="31">31 - Guitar Harmonics</option>
                <option :value="27">27 - Electric Guitar (clean)</option>
            </select>
            <div class="form-text">
                Which preset in the chosen SoundFont to use for distorted/overdriven guitar tracks.
            </div>
        </div>

        <!-- Tab/Score Display Scale -->
        <div class="mb-3">
            <label for="scale" class="form-label">Tab/Score Display Scale</label>
            <select id="scale" class="form-select" v-model.number="setting.scale">
                <option :value="0.8">80%</option>
                <option :value="1">100%</option>
                <option :value="1.1">110%</option>
                <option :value="1.2">120%</option>
                <option :value="1.3">130%</option>
                <option :value="1.4">140%</option>
                <option :value="1.5">150%</option>
                <option :value="2">200%</option>
                <option :value="3">300%</option>
            </select>
        </div>

        <!-- Scroll Mode -->
        <div class="mb-3">
            <label for="scrollMode" class="form-label">
                Scroll
                <span v-if='setting.scoreStyle === "horizontal-tab"'> (Force Smooth Scroll for Horizontal Tab)</span>
            </label>
            <select id="scrollMode" class="form-select" v-model="setting.scrollMode" :disabled='setting.scoreStyle === "horizontal-tab"'>
                <option :value="ScrollMode.Continuous">Scroll</option>
                <option :value="ScrollMode.Off">Off</option>
                <option :value="ScrollMode.Smooth">Smooth Scroll</option>
            </select>
        </div>

        <!-- Show Key Signature -->
        <div class="mb-3">
            <label for="showKeySignature" class="form-label">Show Key Signature</label>
            <select id="showKeySignature" class="form-select" v-model="setting.showKeySignature">
                <option :value="true">Yes</option>
                <option :value="false">No</option>
            </select>
        </div>

        <!-- Show Sync Offset -->
        <div class="mb-3">
            <label for="showSyncOffset" class="form-label">Show Sync Offset in Tab View</label>
            <select id="showSyncOffset" class="form-select" v-model="setting.showSyncOffset">
                <option :value="true">Yes</option>
                <option :value="false">No</option>
            </select>
        </div>

        <!-- Toolbar Auto-hide -->
        <div class="mb-3">
            <label for="toolbarAutoHide" class="form-label">Auto-hide bottom toolbar</label>
            <select id="toolbarAutoHide" class="form-select" v-model="setting.toolbarAutoHide">
                <option :value="false">No</option>
                <option :value="true">Yes</option>
            </select>
        </div>

        <h2 class="mt-5 mb-4">Assists</h2>

        <!-- Note Color refer to SettingSchema   noteColor: z.enum(["rocksmith", "none"]).default("none"), -->
        <div class="mb-3">
            <label for="noteColor" class="form-label">Tab Number Color</label>
            <select id="noteColor" class="form-select" v-model="setting.noteColor">
                <option value="none">No Color</option>
                <option value="rocksmith">Rocksmith 2014 Color Scheme</option>
                <option value="louis-bass-v">Louis' 5-string Bass Color Scheme</option>
            </select>
        </div>

        <!--     cursor: z.enum(["animated", "instant", "bar", "invisible"]).default("animated"),-->
        <div class="mb-3">
            <label for="cursor" class="form-label">Cursor Style</label>
            <select id="cursor" class="form-select" v-model="setting.cursor">
                <option value="invisible">No Cursor</option>
                <option value="animated">Cursor (Smooth)</option>
                <option value="instant">Cursor (Instant)</option>
                <option value="bar">Bar</option>
            </select>
        </div>

        <p class="text-secondary">Tips: If you want to check if the sync points is correct, "Cursor (Instant)" is a good indicator.</p>

        <h2 class="mt-5 mb-4">Tab List</h2>

        <!-- Group by artist -->
        <div class="mb-3">
            <label for="groupByArtist" class="form-label">Group tabs by Artist</label>
            <select id="groupByArtist" class="form-select" v-model="setting.groupByArtist">
                <option :value="false">No</option>
                <option :value="true">Yes</option>
            </select>
        </div>

        <!-- Group by tuning -->
        <div class="mb-3">
            <label for="groupByTuning" class="form-label">Group tabs by Tuning</label>
            <select id="groupByTuning" class="form-select" v-model="setting.groupByTuning">
                <option :value="false">No</option>
                <option :value="true">Yes</option>
            </select>
            <div class="form-text">
                Tuning is detected from the tab file when it is imported (e.g. Standard, Drop C, Drop B, Drop C#).
                With both options on, your library is grouped by artist and then by tuning.
            </div>
        </div>

        <h2 class="mt-5 mb-4">Others</h2>

        <div class="mb-3">
            <label class="form-label">Load/Save Settings to Server</label>

            <div class="d-flex gap-2">
                <button class="btn btn-secondary" :disabled="isProcessing" @click.prevent="loadFromServer">Load from Server</button>
                <button class="btn btn-secondary" :disabled="isProcessing" @click.prevent="saveToServer">Save to Server</button>
                <button class="btn btn-danger" :disabled="isProcessing" @click.prevent="resetToDefault">Reset Local</button>
            </div>
        </div>
    </div>
</template>

<style scoped lang="scss"></style>
