#!/usr/bin/env python3
"""Idempotent Twilio wiring for a deployed Paddle server:
- the phone number's voice webhook -> <base>/voice (POST), status callback -> <base>/call-status
- a TwiML App ("paddle-calls") with the same voice URL, used by browser (Voice JS SDK) callers.
Prints the TwiML App SID. No purchases, no account changes."""
import argparse, os, sys
import requests
sys.path.insert(0, os.path.dirname(__file__))
import twilio_env

ap = argparse.ArgumentParser()
ap.add_argument('--base', required=True, help='public https origin, e.g. https://paddle-saleroom.fly.dev')
a = ap.parse_args()
env = twilio_env.load(); B, AUTH = twilio_env.api(env)
voice, status = a.base.rstrip('/') + '/voice', a.base.rstrip('/') + '/call-status'

nums = requests.get(B + '/IncomingPhoneNumbers.json', auth=AUTH, params={'PhoneNumber': env['TWILIO_PHONE_NUMBER']}, timeout=30).json()['incoming_phone_numbers']
assert len(nums) == 1, 'phone number not found on this account'
r = requests.post(f"{B}/IncomingPhoneNumbers/{nums[0]['sid']}.json", auth=AUTH, timeout=30,
                  data={'VoiceUrl': voice, 'VoiceMethod': 'POST', 'StatusCallback': status, 'StatusCallbackMethod': 'POST'})
r.raise_for_status(); print('number voice_url =', r.json()['voice_url'])

apps = requests.get(B + '/Applications.json', auth=AUTH, params={'FriendlyName': 'paddle-calls'}, timeout=30).json()['applications']
data = {'FriendlyName': 'paddle-calls', 'VoiceUrl': voice, 'VoiceMethod': 'POST', 'StatusCallback': status, 'StatusCallbackMethod': 'POST'}
r = requests.post(f"{B}/Applications/{apps[0]['sid']}.json" if apps else B + '/Applications.json', auth=AUTH, data=data, timeout=30)
r.raise_for_status(); print('twiml_app_sid =', r.json()['sid'])
