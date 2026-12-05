"""Twilio credentials for the scripts: read from the environment, else from ~/.config/twilio/twilio.env (never the repo)."""
import os

def load() -> dict:
    env = {}
    path = os.path.expanduser(os.environ.get('TWILIO_ENV_FILE', '~/.config/twilio/twilio.env'))
    if os.path.exists(path):
        for line in open(path):
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                env[k] = v
    for k in ('TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_PHONE_NUMBER'):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env

def api(env: dict) -> tuple[str, tuple[str, str]]:
    sid = env['TWILIO_ACCOUNT_SID']
    return f'https://api.twilio.com/2010-04-01/Accounts/{sid}', (sid, env['TWILIO_AUTH_TOKEN'])
