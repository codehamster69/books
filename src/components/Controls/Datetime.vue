<script lang="ts">
import { defineComponent } from 'vue';
import { fyo } from 'src/initFyo';
import DateVue from './Date.vue';
import { DateTime } from 'luxon';

export default defineComponent({
  extends: DateVue,
  computed: {
    inputType() {
      return 'datetime-local';
    },
    inputValue(): string {
      let value = this.value;
      if (typeof value === 'string') {
        value = new Date(value);
      }

      if (value instanceof Date && !Number.isNaN(value.valueOf())) {
        return DateTime.fromJSDate(value).toISO().split('.')[0];
      }

      return '';
    },
    formattedValue(): string {
      const value = this.parse(this.value);
      // Midnight means that only a date was given
      const hasTime =
        value instanceof Date && (value.getHours() || value.getMinutes());
      return fyo.format(value, hasTime ? this.df : 'Date', this.doc);
    },
  },
});
</script>
