<script lang="ts">
  import { catalog, staticNavigation } from "../catalog";
  const icons: Record<string, string> = {
    "github.com": "github", "www.linkedin.com": "linkedin", "www.facebook.com": "facebook",
    "blog.marwanfazora.com": "blog", "marwanfazora.com": "globe"
  };
</script>
<div class="container">
  <div class="row">
    <div class="col-md-6">
      <div class="footer-logo">
        <img class="logo-light" src="/brand/logo-light.svg" alt="فذكر" width="144" height="56" />
        <img class="logo-dark" src="/brand/logo-dark.svg" alt="فذكر" width="144" height="56" />
      </div>
      <div class="footer-text">
        <p>موقع فذكر هو موقع عربي يقدم محتوى إسلامي شامل في شتى المجالات، نسعى لنشر الفائدة والمعرفة للجميع.</p>
        <p class="suggestions">نحن نعمل على تطوير وتحسين الموقع باستمرار، لذا نشجعكم على الاتصال بنا إذا كان لديك أي اقتراحات.</p>
        <p><strong>اللهم اغفر لجدي وجدتي وارحمهما 🤲</strong></p>
      </div>
      <div class="social-icons"><ul>
        {#each ($catalog?.navigation ?? staticNavigation).filter(link => link.type === "2") ?? [] as link}
          <li><a href={link.href} aria-label={link.name} title={link.name} target="_blank" rel="noopener noreferrer">
            {#if icons[new URL(link.href, "https://fathaker.com").hostname]}
              <span class="social-icon" style:--icon={'url(/brand/social/' + icons[new URL(link.href, "https://fathaker.com").hostname] + '.svg)'}></span>
            {:else}{link.name}{/if}
          </a></li>
        {/each}
      </ul></div>
    </div>
    <div class="col-md-6 footer-menu"><ul>
      {#each ($catalog?.navigation ?? staticNavigation).filter(link => link.type === "1") ?? [] as link}
        <li><a href={link.href}>{link.name}</a></li>
      {/each}
    </ul></div>
  </div>
  <div class="footer-text"><p>جميع الحقوق محفوظة © {new Date().getFullYear()} - موقع فذكر</p></div>
</div>
