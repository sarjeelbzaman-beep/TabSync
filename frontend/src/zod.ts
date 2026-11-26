import * as z from "zod";
import { ScrollMode } from "@coderline/alphatab";

export const SettingSchema = z.object({
    scoreStyle: z.enum(["tab", "score-tab", "score", "auto", "horizontal-tab"]).default("tab"),
    scoreColor: z.enum(["light", "dark"]).default("dark"),
    noteColor: z.enum(["rocksmith", "louis-bass-v", "none"]).default("rocksmith"),
    cursor: z.enum(["animated", "instant", "bar", "invisible"]).default(
        "animated",
    ),
    scrollMode: z.enum(ScrollMode).default(ScrollMode.Continuous),
    groupByArtist: z.boolean().default(false),
    groupByTuning: z.boolean().default(false),
    showKeySignature: z.boolean().default(false),
    showSyncOffset: z.boolean().default(true),
    scale: z.number().min(0.1).default(1),
    toolbarAutoHide: z.boolean().default(false),
    preferredInstrument: z.enum(["none", "bass", "guitar"]).default("none"),
    // Extra SoundFont (file name in data/soundfonts/) used for distorted/overdriven
    // guitar tracks. Empty = use the built-in SoundFont only.
    guitarSoundFont: z.string().default(""),
    // MIDI program (0-based) the metal-guitar preset lives at. 30 = Distortion Guitar.
    guitarProgram: z.number().int().min(0).max(127).default(30),
});
export type Setting = z.infer<typeof SettingSchema>;
