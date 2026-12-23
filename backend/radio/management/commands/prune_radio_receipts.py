from datetime import timedelta

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from radio.models import RadioViewReceipt

# A client gives up on a view whose delivery it cannot confirm after 150 days
# (`UNCONFIRMED_VIEW_DAYS` in frontend/src/lib/v2/radioQueue.ts). Keep receipts for longer than that.
MINIMUM_DAYS = 180


class Command(BaseCommand):
    help = 'Delete old view receipts. Counters and likes are not touched.'

    def add_arguments(self, parser):
        parser.add_argument('--older-than-days', type=int, default=MINIMUM_DAYS)
        parser.add_argument('--batch-size', type=int, default=5000)
        parser.add_argument('--dry-run', action='store_true')

    def handle(self, *args, older_than_days, batch_size, dry_run, **options):
        if older_than_days < MINIMUM_DAYS:
            raise CommandError(f'Receipts younger than {MINIMUM_DAYS} days still protect against double counting.')
        if batch_size < 1:
            raise CommandError('--batch-size must be positive.')
        old = RadioViewReceipt.objects.filter(received_at__lt=timezone.now() - timedelta(days=older_than_days))
        if dry_run:
            self.stdout.write(f'{old.count()} receipts would be deleted.')
            return
        deleted = 0
        while ids := list(old.values_list('pk', flat=True)[:batch_size]):
            deleted += RadioViewReceipt.objects.filter(pk__in=ids).delete()[0]
        self.stdout.write(f'{deleted} receipts deleted.')
