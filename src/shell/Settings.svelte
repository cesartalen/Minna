<script lang="ts">
  import { allow, deny, plugins } from "../plugins.svelte.ts";
</script>

<div>
  <h2>Plugins</h2>
  <p class="quiet">A plugin can read all your notes and send them away. Turn on only those you trust.</p>
  {#each plugins.list as p (p.id)}
    <p>
      <b>{p.name}</b> <span class="quiet">{plugins.errors[p.id] ?? p.error}</span>
      {#if p.offer}<button class="btn" onclick={() => allow(p.id, p.offer)}>Turn on</button>
      {:else}<button class="btn alt" onclick={() => deny(p.id)}>Turn off</button>{/if}
    </p>
  {/each}
  <form method="dialog"><button class="btn">Close</button></form>
</div>

<style>
  h2 { font-size: 27px; line-height: 32px; letter-spacing: -.035em; }
  p { display: flex; align-items: center; gap: 12px; margin: 12px 0; }
  p span { flex: 1; }
</style>
