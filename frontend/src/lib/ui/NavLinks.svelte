<script lang="ts">
  import { page } from "$app/state";
</script>

<a
  href="/radio/"
  class="brand-nav-link"
  class:active={page.url.pathname.startsWith("/radio/") ||
    page.url.pathname === "/"}
  aria-current={page.url.pathname.startsWith("/radio/") ? "page" : undefined}
  ><svg viewBox="0 0 24 24" aria-hidden="true"
    ><circle cx="12" cy="12" r="2" /><path
      d="M8.5 8.5a5 5 0 0 0 0 7m7-7a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13m13-13a9 9 0 0 1 0 13"
    /></svg
  ><span>الإذاعات</span></a
>
<a
  href="/verses/search/"
  class="brand-nav-link"
  class:active={page.url.pathname.startsWith("/verses/search/")}
  aria-current={page.url.pathname.startsWith("/verses/search/")
    ? "page"
    : undefined}
  ><svg viewBox="0 0 24 24" aria-hidden="true"
    ><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg
  ><span>البحث</span></a
>
<a
  href="/verses/mushaf/"
  class="brand-nav-link"
  class:active={page.url.pathname.startsWith("/verses/mushaf/")}
  aria-current={page.url.pathname.startsWith("/verses/mushaf/")
    ? "page"
    : undefined}
  ><svg viewBox="0 0 24 24" aria-hidden="true"
    ><path
      d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1m0-15c3-2 6-2 9-1v15c-3-1-6-1-9 1V5Z"
    /></svg
  ><span>المصحف</span></a
>
