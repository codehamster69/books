<script>
/**
 * HSN/SAC code with offline search of the GST portal's master: type a code
 * prefix ("8471") or words ("laptop", "legal services") and pick a line.
 * Any code can still be typed by hand; the field keeps just the code.
 */
import AutoComplete from './AutoComplete.vue';
import { readableHsnDescription, searchHsn } from 'regional/in/hsn';

// Long chapter texts are cut; the dropdown also caps its own width.
const MAX_LABEL = 60;

export default {
  name: 'HsnCode',
  extends: AutoComplete,
  computed: {
    options() {
      return [];
    },
    canLink() {
      return false;
    },
  },
  methods: {
    getLinkValue(value) {
      return value ?? '';
    },
    async getSuggestions(keyword = '') {
      const found = await searchHsn(keyword || String(this.value ?? ''));
      return found.map(({ code, description }) => {
        let text = readableHsnDescription(description);
        if (text.length > MAX_LABEL) {
          text = text.slice(0, MAX_LABEL - 1) + '…';
        }
        return { value: code, label: `${code} · ${text}` };
      });
    },
    setSuggestion(suggestion) {
      if (suggestion?.value) {
        this.setLinkValue(suggestion.value);
        this.triggerChange(suggestion.value);
      }
    },
    async onBlur(label, toggleDropdown) {
      this.isFocused = false;
      this.closeDropdown(null, toggleDropdown);
      const typed = String(label ?? '').trim();
      // Words left in the box (a search, not a code) are not saved.
      const code = /^[0-9]{2,8}$/.test(typed) ? typed : this.value ?? '';
      this.setLinkValue(code);
      if (code !== (this.value ?? '')) {
        this.triggerChange(code);
      }
    },
    onInput(e, toggleDropdown) {
      if (this.isReadOnly) {
        return;
      }
      this.updateSuggestions(e.target.value);
      toggleDropdown(true);
      this.isDropdownOpen = true;
    },
  },
};
</script>
