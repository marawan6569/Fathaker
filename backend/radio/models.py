from django.db import models
from django.db.models import F
from django.db.models.functions import Least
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

    COUNTERS = ("likes_count", "views_count")
    MAX_COUNT = 2 ** 31 - 1  # what the counter columns hold on PostgreSQL

    class Meta:
        ordering = ["rank"]

    @classmethod
    def count(cls, *, views=0, likes=0, **lookup):
        """Add to the counters of one station inside the database. True if there is such a station.

        A total that would not fit stays at the maximum instead of failing.
        """
        return bool(cls.objects.filter(**lookup).update(
            views_count=Least(F("views_count"), cls.MAX_COUNT - views) + views,
            likes_count=Least(F("likes_count"), cls.MAX_COUNT - likes) + likes,
        ))

    def save(self, *args, **kwargs):
        """Saving an existing station leaves its counters alone, whatever this instance holds.

        The instance may have been read before other visitors were counted, as in an open Admin form.
        `count` adds to the counters. `update_fields` can still name them explicitly.
        """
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
        if self.pk and not self._state.adding and not args and not kwargs.keys() & {"force_insert", "update_fields"}:
            untouched = {*self.COUNTERS, *self.get_deferred_fields()}
            kwargs["update_fields"] = [
                f.name for f in self._meta.concrete_fields if not f.primary_key and f.attname not in untouched
            ]
        super().save(*args, **kwargs)

    def stream_link(self):
        return mark_safe(f"<a href='{self.stream_url}' target='_blank'>{self.stream_url}</a>")

    def __str__(self):
        return self.name
