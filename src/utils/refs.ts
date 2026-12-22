import { reactive, ref } from 'vue';
import type { HistoryState } from 'vue-router';

export const showSidebar = ref(true);
export const docsPathRef = ref<string>('');
export const systemLanguageRef = ref<string>('');
export const historyState = reactive({
  forward: !!(history.state as HistoryState)?.forward,
  back: !!(history.state as HistoryState)?.back,
});
/** The About window; `check` makes it look for updates straight away. */
export const about = reactive({ open: false, check: false });
