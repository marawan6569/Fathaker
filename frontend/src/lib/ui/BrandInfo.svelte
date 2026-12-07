<script lang="ts">
  import { catalog, staticNavigation } from "../catalog";
  const icons: Record<string, string> = {
    "github.com": "github", "www.linkedin.com": "linkedin", "www.facebook.com": "facebook",
    "blog.marwanfazora.com": "blog", "marwanfazora.com": "globe"
  };
  const socialLinks = $derived(($catalog?.navigation ?? staticNavigation).filter((link) => link.type === "2"));
  const menuLinks = $derived(($catalog?.navigation ?? staticNavigation).filter((link) => link.type === "1"));
</script>
<div class="container footer-inner">
  <div class="footer-grid" class:has-menu={menuLinks.length > 0}>
    <div class="footer-brand-col">
      <div class="footer-logo">
        <img class="logo-light" src="/brand/logo-light.svg" alt="فذكر" width="124" height="48" />
        <img class="logo-dark" src="/brand/logo-dark.svg" alt="فذكر" width="124" height="48" />
      </div>
      <div class="footer-text">
        <p>موقع فذكر هو موقع عربي يقدم محتوى إسلامي شامل في شتى المجالات، نسعى لنشر الفائدة والمعرفة للجميع.</p>
        <p class="suggestions">نحن نعمل على تطوير وتحسين الموقع باستمرار، لذا نشجعكم على الاتصال بنا إذا كان لديك أي اقتراحات.</p>
      </div>
    </div>
    {#if menuLinks.length > 0}
      <div class="footer-menu">
        <ul>
          {#each menuLinks as link}
            <li><a href={link.href}>{link.name}</a></li>
          {/each}
        </ul>
      </div>
    {/if}
    <div class="footer-social-col">
      <div class="social-icons">
        <ul>
          {#each socialLinks as link}
            <li><a href={link.href} aria-label={link.name} title={link.name} target="_blank" rel="noopener noreferrer">
              {#if icons[new URL(link.href, "https://fathaker.com").hostname]}
                <span class="social-icon" style:--icon={'url(/brand/social/' + icons[new URL(link.href, "https://fathaker.com").hostname] + '.svg)'}></span>
              {:else}{link.name}{/if}
            </a></li>
          {/each}
        </ul>
      </div>
    </div>
  </div>
  <div class="footer-bottom">
    <p class="footer-prayer"><strong>اللهم اغفر لجدي وجدتي وارحمهما 🤲</strong></p>
    <p class="footer-copy">جميع الحقوق محفوظة © {new Date().getFullYear()} - موقع فذكر</p>
  </div>
</div>
