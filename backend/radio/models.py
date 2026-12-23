from django.db import models
from django.utils.text import slugify
from taggit.managers import TaggableManager
from django.utils.safestring import mark_safe
from django.utils.translation import gettext as _


class Radio(models.Model):
    name = models.CharField(max_length=100, verbose_name=_("Radio Name"))
    stream_url = models.URLField(verbose_name=_("Radio Stream URL"))
    description = models.TextField(null=True, blank=True, verbose_name=_("Radio Description"))
    image = models.ImageField(upload_to="radio/", null=True, blank=True, verbose_name=_("Radio Image"))

    rank = models.IntegerField(unique=True, null=False, blank=False, verbose_name=_("Radio Rank"))
    likes_count = models.IntegerField(default=0, verbose_name=_("Likes Count"))
    views_count = models.IntegerField(default=0, verbose_name=_("Views Count"))
    slug = models.SlugField(max_length=150, unique=True, allow_unicode=True, blank=True, verbose_name=_("Slug"))

    # `db_default` lets a rolled-back release keep inserting rows after the column exists.
    is_active = models.BooleanField(
        default=True, db_default=True, verbose_name=_("Active"),
        help_text=_("Inactive stations are hidden from visitors. Their counters and history are kept."),
    )

    tags = TaggableManager(blank=True)

    class Meta:
        ordering = ["rank"]

    def save(self, *args, **kwargs):
        if not self.slug:
            base_slug = slugify(self.name, allow_unicode=True)
            if not base_slug:
                base_slug = f"radio-{self.pk or 'new'}"
            slug = base_slug
            counter = 1
            while Radio.objects.filter(slug=slug).exclude(pk=self.pk).exists():
                slug = f"{base_slug}-{counter}"
                counter += 1
            self.slug = slug
        super().save(*args, **kwargs)

    def stream_link(self):
        return mark_safe(f"<a href='{self.stream_url}' target='_blank'>{self.stream_url}</a>")

    def __str__(self):
        return self.name



class RadioInstallationLike(models.Model):
    """The one cumulative like that an anonymous installation can add to a station.

    Kept permanently: it is not the current favorite, so removing a favorite never deletes it.
    `installation_id` is a random UUID made by the client. It identifies no person or device.
    """
    installation_id = models.UUIDField(verbose_name=_("Installation"))
    radio = models.ForeignKey(Radio, on_delete=models.CASCADE, related_name="installation_likes")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["installation_id", "radio"], name="radio_one_like_per_installation"),
        ]

    def __str__(self):
        return f"{self.radio_id}: {self.installation_id}"


class RadioViewReceipt(models.Model):
    """Proof that a view event was counted, so that a repeated delivery is not counted again.

    Deliberately holds neither the station nor the installation: it cannot be read as a history.
    `prune_radio_receipts` removes old rows without touching any counter.
    """
    event_id = models.UUIDField(primary_key=True, editable=False)
    received_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return str(self.event_id)
