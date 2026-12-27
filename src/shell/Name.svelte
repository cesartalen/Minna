<script lang="ts">
  let { name = "Minna" }: { name?: string } = $props();
  const letters = $derived([...name]);
</script>

<!-- The name grows heavier letter by letter, the way a thing settles in the memory. -->
<span class="name" role="img" aria-label={name} style:font-size="{Math.max(16, Math.min(27, 230 / letters.length))}px">
  {#each letters as letter, i}<i style:font-weight={900 - (660 * (letters.length - 1 - i)) / (letters.length - 1 || 1)}>{letter}</i>{/each}
</span>

<style>
  .name { line-height: 32px; letter-spacing: -.055em; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
  i { font-style: normal; }
</style>
