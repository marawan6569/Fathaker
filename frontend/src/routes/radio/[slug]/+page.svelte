<script lang="ts">
  let { data }: { data: { name: string; slug: string } } = $props();
</script>

<svelte:head><title>{data.name} | فذكر</title></svelte:head>
<h1>{data.name}</h1>
<a href="/radio/">دليل الإذاعات</a>
