<script setup lang="ts">
import { useRoute } from "vue-router";
import { Notifications } from "@kyvg/vue3-notification";
import { computed, ref } from "vue";
const route = useRoute();

// @ts-ignore
const version = ref(appVersion);
const hideFooter = computed(() => route.meta?.hideFooter);
</script>

<template>
    <div>
        <!-- Add :key to disable vue router re-use the same component -->
        <router-view :key="route.fullPath" />

        <footer v-if="!hideFooter" class="my-5">
            It's MyTabs
            <span class="version me-3">{{ version }}</span>
            <a href="https://github.com/louislam/its-mytabs" target="_blank">GitHub</a>
        </footer>

        <notifications position="bottom right" :max="6" :pause-on-hover="true">
            <template #body="props">
                <div :class="['vue-notification-template', props.class]" @click="props.close">
                    <button
                        class="vn-close"
                        type="button"
                        aria-label="Dismiss notification"
                        title="Dismiss"
                        @click.stop="props.close"
                    >
                        ×
                    </button>
                    <div v-if="props.item.title" class="notification-title">{{ props.item.title }}</div>
                    <div class="notification-content">{{ props.item.text }}</div>
                </div>
            </template>
        </notifications>
    </div>
</template>

<style lang="scss" scoped>
@import "../styles/vars.scss";

footer {
    text-align: center;
    font-size: 0.9rem;
    color: $color2-dark;

    a {
        color: $color2-dark;
    }
}
</style>
