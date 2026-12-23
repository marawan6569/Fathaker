"""Django for the browser tests, in which every process checks its database target for itself.

    python pinned_django.py migrate --noinput          any manage.py command
    gunicorn --pythonpath <this directory> pinned_django:application

With DATABASE_URL, the target must be the declared throwaway server (`quran_core/safety.py`). The check
runs before the first connection of each process and replaces Django's settings with the validated ones.
A check in one process says nothing about the next, which reads the original address again.
Run it from `backend/`.
"""
import os
import sys

sys.path.insert(0, os.getcwd())
os.environ['DJANGO_SETTINGS_MODULE'] = 'fathaker.settings'

import django  # noqa: E402

django.setup()
if os.environ.get('DATABASE_URL'):
    from quran_core.safety import pin_disposable_pg_connection

    pin_disposable_pg_connection()

if __name__ == '__main__':
    from django.core.management import execute_from_command_line

    execute_from_command_line(['manage.py', *sys.argv[1:]])
else:
    from fathaker.wsgi import application  # noqa: F401
