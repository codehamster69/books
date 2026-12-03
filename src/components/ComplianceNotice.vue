<template>
  <div
    v-if="visible"
    class="text-sm px-3 py-2 border rounded"
    :class="
      status.isStale
        ? 'border-amber-500 text-gray-900 dark:text-gray-25'
        : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'
    "
    role="status"
  >
    <template v-if="status.isStale">
      <p class="font-semibold text-amber-700 dark:text-amber-400">
        {{ t`GST rules may be out of date` }}
      </p>
      <p class="mt-1">
        {{
          t`Ledra's GST rates, limits and return formats were last checked against official sources on ${reviewedOn} (${status.daysSinceReview} days ago). Government rules may have changed since then. Update Ledra, or confirm rates and return formats on the GST portal before you file.`
        }}
      </p>
    </template>
    <p v-else>
      {{ t`GST rules checked against official sources up to ${reviewedOn}.` }}
    </p>
  </div>
</template>
<script lang="ts">
import { DateTime } from 'luxon';
import { ComplianceStatus, getComplianceStatus } from 'regional/in/gst-rules';
import { fyo } from 'src/initFyo';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'ComplianceNotice',
  props: {
    /** Show the "last checked" line even when the rules are current */
    alwaysShow: { type: Boolean, default: false },
  },
  computed: {
    status(): ComplianceStatus {
      return getComplianceStatus(DateTime.local().toISODate());
    },
    reviewedOn(): string {
      return DateTime.fromISO(this.status.lastReviewed).toLocaleString(
        DateTime.DATE_MED
      );
    },
    visible(): boolean {
      const isIndia = fyo.singles.SystemSettings?.countryCode === 'in';
      return isIndia && (this.alwaysShow || this.status.isStale);
    },
  },
});
</script>
