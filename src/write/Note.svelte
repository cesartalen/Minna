<script lang="ts">
  import Slot from "../Slot.svelte";
  import type { Sheet } from "../types.ts";
  let { sheet }: { sheet: Sheet; w: number; h: number } = $props();
</script>

<Slot kind="piece" id="editor" props={{ note: sheet.note }} />
