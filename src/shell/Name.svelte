<script lang="ts">
  const letters = [..."Minna"];
</script>

<!-- The name grows heavier letter by letter, the way a thing settles in the memory. -->
<span class="name" role="img" aria-label="Minna">
  {#each letters as letter, i}<i style:font-weight={240 + i * 165}>{letter}</i>{/each}
</span>

<style>
  .name { font-size: 27px; line-height: 32px; letter-spacing: -.055em; }
  i { font-style: normal; }
</style>
