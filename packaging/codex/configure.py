#!/usr/bin/env python3
"""Configure this desktop plugin outside its install directory. Never prints credentials."""
import getpass
import json
import os
from pathlib import Path
import sys
import tempfile

root = Path(__file__).resolve().parent
manifest = json.loads((root / 'runtime' / 'manifest.json').read_text())
if os.name == 'nt':
    base = Path(os.environ.get('APPDATA', Path.home())) / 'DivergeIT' / 'MCP'
else:
    base = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')) / 'divergeit-mcp'
base = Path(os.environ.get('DIVERGEIT_MCP_CONFIG_DIR', base))
target = base / (manifest['name'] + '.json')
if '--help' in sys.argv:
    print('Run this script interactively to save the original MCPB settings in a private local JSON file.')
    print('The file contains credentials in plaintext. Existing secret-manager environment variables also work and take precedence.')
    print('No login, API request, or plugin installation is performed. Press Ctrl-C to cancel.')
    print('Settings location:', target)
    raise SystemExit(0)
if not sys.stdin.isatty():
    raise SystemExit('Run configure.py in an interactive terminal. Do not paste credentials into chat.')
settings = json.loads(target.read_text()) if target.exists() else {}
print(manifest.get('display_name', manifest['name']))
print('Keep your existing credentials and sign-in methods. Enter keeps a saved value or its default.')
print('A single dash clears an optional saved value. Secrets are hidden while typing.')
print('Settings are stored as plaintext outside the plugin; macOS/Linux permissions are restricted to your account.')
print('Use your existing secret-manager environment variables instead if you do not want a settings file.')
if input('Continue with a local settings file? [y/N] ').lower() != 'y':
    raise SystemExit('No changes made.')
for key, field in manifest.get('user_config', {}).items():
    saved = key in settings and settings[key] not in ('', None)
    label = field.get('title', key)
    if saved:
        suffix = ' [saved; Enter keeps it]'
    elif 'default' in field:
        suffix = ' [default: ' + str(field['default']) + ']'
    else:
        suffix = ' [optional]' if not field.get('required') else ' [required]'
    if field.get('description'):
        print('\n' + field['description'])
    while True:
        value = (getpass.getpass if field.get('sensitive') else input)(label + suffix + ': ')
        if value == '':
            break
        if value == '-':
            settings.pop(key, None)
            break
        try:
            if field['type'] == 'boolean':
                if value.lower() not in ('true', 'false', 'yes', 'no', 'y', 'n'):
                    raise ValueError('Enter yes or no.')
                value = value.lower() in ('true', 'yes', 'y')
            elif field['type'] == 'number':
                value = float(value)
                if not __import__('math').isfinite(value):
                    raise ValueError('Enter a finite number.')
                if value < field.get('min', float('-inf')) or value > field.get('max', float('inf')):
                    raise ValueError('Number is outside the allowed range.')
            settings[key] = value
            break
        except ValueError as error:
            print(str(error))
base.mkdir(parents=True, exist_ok=True, mode=0o700)
fd, temp = tempfile.mkstemp(prefix='.' + manifest['name'] + '-', dir=base)
try:
    with os.fdopen(fd, 'w') as output:
        json.dump(settings, output, indent=2)
        output.write('\n')
    os.chmod(temp, 0o600)
    os.replace(temp, target)
finally:
    if os.path.exists(temp):
        os.unlink(temp)
print('Saved settings:', target)
print('Restart the plugin to use them. No credentials were verified or sent.')
