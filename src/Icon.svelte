<script lang="ts">
  import { icons } from "./ui.ts";
  let { of }: { of: keyof typeof icons } = $props();
</script>

<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d={icons[of]} /></svg>
