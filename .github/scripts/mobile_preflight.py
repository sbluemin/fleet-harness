"""Read-only transition checks against the last shell release. Never log API bodies."""
import hashlib
import json
import os
import plistlib
import re
import subprocess
import tempfile
import time
from base64 import b64decode
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import jwt
from cryptography.hazmat.primitives.serialization import Encoding, pkcs12
from cryptography.x509.oid import NameOID

APP = 'com.dotobokuri.fleet.mobile'
ENV = os.environ
FAILED = []


def require(condition):
    if not condition:
        raise ValueError('check failed')


def check(label, operation):
    try:
        result = operation()
    except Exception as error:
        reason = f'HTTP {error.code}' if isinstance(error, HTTPError) else type(error).__name__
        print(f'::error::{label}: {reason}')
        FAILED.append(label)
        return None
    print(f'PASS: {label}')
    return result


def command(*args, data=None):
    return subprocess.run(args, input=data, check=True, capture_output=True).stdout


def api(url, token, body=None):
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
    request = Request(url, data=json.dumps(body).encode() if body else None, headers=headers)
    with urlopen(request, timeout=45) as response:
        return json.load(response)


def names(key):
    groups = {group.strip() for group in ENV[key].split(',')}
    require('' not in groups)
    return groups


def signing():
    profile = plistlib.loads(command('openssl', 'cms', '-verify', '-inform', 'DER', '-noverify',
                                    data=b64decode(ENV['PROFILE'])))
    ent = profile['Entitlements']
    team, = profile['TeamIdentifier']
    require(ent['application-identifier'] == team + '.' + APP)
    require(ent['com.apple.developer.team-identifier'] == team)
    require(ent['get-task-allow'] is False and ent['beta-reports-active'] is True)
    require('ProvisionedDevices' not in profile and not profile.get('ProvisionsAllDevices'))
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    require(profile['CreationDate'] <= now < profile['ExpirationDate'])
    key, cert, _ = pkcs12.load_key_and_certificates(b64decode(ENV['CERT']), ENV['CERT_PW'].encode())
    require(key and cert.not_valid_before <= now < cert.not_valid_after)
    require(cert.subject.get_attributes_for_oid(NameOID.ORGANIZATIONAL_UNIT_NAME)[0].value == team)
    require(cert.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value.startswith('Apple Distribution:'))
    der = cert.public_bytes(Encoding.DER)
    require(der in profile['DeveloperCertificates'])
    return der


ASC = 'https://api.appstoreconnect.apple.com/v1/'


def apple_token():
    now = int(time.time())
    return jwt.encode({'iss': ENV['ASC_ISSUER_ID'], 'iat': now, 'exp': now + 600,
                       'aud': 'appstoreconnect-v1'}, b64decode(ENV['ASC_KEY']),
                      algorithm='ES256', headers={'kid': ENV['ASC_KEY_ID']})


def testflight_target():
    token = apple_token()
    app, = api(ASC + 'apps?filter[bundleId]=' + APP, token)['data']
    require(app['attributes']['bundleId'] == APP)
    query = '?filter[app]=' + app['id']
    groups = api(ASC + 'betaGroups' + query + '&limit=200', token)['data']
    internal = {g['attributes']['name']: g['id'] for g in groups if g['attributes']['isInternalGroup']}
    return query, [internal[name] for name in names('ASC_GROUPS')]


def build_ceiling(platform, highest):
    print(platform, 'maximum build:', highest)
    if ENV['TARGET'] in (platform, 'both', 'verify'):
        require(int(ENV['BUILD_NUMBER']) > highest)


def apple():
    query, _ = testflight_target()
    token = apple_token()
    url = ASC + 'builds' + query + '&limit=200'
    builds = []
    while url:
        require(url.startswith('https://api.appstoreconnect.apple.com/v1/builds?'))
        page = api(url, token)
        builds.extend(b['attributes'] for b in page['data'])
        url = page['links'].get('next')
    require(any(b['processingState'] == 'VALID' for b in builds))
    build_ceiling('ios', max(int(b['version']) for b in builds))


def google():
    credentials = json.loads(ENV['FIREBASE_SERVICE_ACCOUNT'])
    now = int(time.time())
    endpoint = 'https://oauth2.googleapis.com/token'
    assertion = jwt.encode({'iss': credentials['client_email'], 'iat': now, 'exp': now + 900,
                            'aud': endpoint, 'scope': 'https://www.googleapis.com/auth/cloud-platform'},
                           credentials['private_key'], algorithm='RS256')
    data = urlencode({'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion': assertion})
    with urlopen(endpoint, data.encode(), timeout=30) as response:
        return json.load(response)['access_token']


def apk_digest(tools, apk):
    cert = command('java', '-cp', tools / 'lib/apksigner.jar',
                   Path(__file__).with_name('ApkSignerCert.java'), apk)
    require(cert)
    return hashlib.sha256(cert).digest()


def store_digest(store):
    cert = command('keytool', '-exportcert', '-keystore', store, '-storepass:env', 'STORE_PW',
                   '-alias', ENV['KEY_ALIAS'])
    return hashlib.sha256(cert).digest()


def firebase(token, folder):
    app = ENV['FIREBASE_APP_ID']
    project = re.fullmatch(r'1:(\d+):android:[0-9a-f]+', app)[1]
    base = 'https://firebaseappdistribution.googleapis.com/v1/projects/' + project

    def package():
        metadata = api(f'https://firebase.googleapis.com/v1beta1/projects/{project}/androidApps/{app}', token)
        require(metadata['appId'] == app and metadata['packageName'] == APP)

    def access():
        groups = api(base + '/groups?pageSize=100', token)['groups']
        require(names('FIREBASE_TESTER_GROUPS') <= {g['name'].split('/')[-1] for g in groups})
        permissions = ['firebaseappdistro.releases.update']
        result = api(f'https://cloudresourcemanager.googleapis.com/v1/projects/{project}:testIamPermissions',
                     token, {'permissions': permissions})
        require(result.get('permissions') == permissions)

    def latest():
        releases = []
        params = {'pageSize': 100}
        while True:
            page = api(f'{base}/apps/{app}/releases?' + urlencode(params), token)
            releases.extend(page.get('releases', []))
            if not page.get('nextPageToken'):
                break
            params['pageToken'] = page['nextPageToken']
        print('Firebase release count:', len(releases))
        build_ceiling('android', max(int(r['buildVersion']) for r in releases))
        old = max(releases, key=lambda r: r['createTime'])
        require(re.fullmatch(r'[0-9.]+', old['displayVersion']))
        print('Firebase latest version and build:', old['displayVersion'], int(old['buildVersion']))
        return old

    def keystore():
        require(all(ENV[k] for k in ('KEY_PW', 'STORE_PW', 'KEY_ALIAS', 'KEYSTORE')))
        store = folder / 'release.jks'
        store.write_bytes(b64decode(ENV['KEYSTORE']))
        return store_digest(store)

    def build_tools():
        return max(p for p in (Path(ENV['ANDROID_HOME']) / 'build-tools').iterdir()
                   if (p / 'apksigner').is_file() and (p / 'aapt').is_file())

    def download():
        url = old['binaryDownloadUri']
        require(url.startswith('https://'))
        apk = folder / 'previous.apk'
        with urlopen(url, timeout=90) as response:
            apk.write_bytes(response.read())
        return apk

    def manifest():
        badging = command(tools / 'aapt', 'dump', 'badging', apk).decode()
        require(badging.startswith(f"package: name='{APP}' versionCode='{old['buildVersion']}'"))

    def signer():
        return apk_digest(tools, apk)

    check('Firebase Android package', package)
    check('Firebase tester groups and release permission', access)
    old = check('Firebase release selection', latest)
    expected = check('Android signing inputs and keystore certificate', keystore)
    tools = check('Android build tools', build_tools)
    if old and tools:
        apk = check('Previous APK download', download)
        if apk:
            check('Android package and version code', manifest)
            actual = check('Verified APK single signer', signer)
            if actual and expected:
                check('Android signer SHA-256 matches keystore', lambda: require(actual == expected))


if __name__ == '__main__':
    os.umask(0o077)
    config = json.loads(Path('runtime/fleet-mobile/app.json').read_text())['expo']
    require(config['ios']['bundleIdentifier'] == config['android']['package'] == APP)
    require(config['version'] == ENV['MOBILE_VERSION'])
    require(config['ios']['buildNumber'] == str(config['android']['versionCode']) == ENV['BUILD_NUMBER'])
    print('Checking Fleet', ENV['MOBILE_VERSION'], 'build', ENV['BUILD_NUMBER'], ENV['GITHUB_SHA'])
    check('iOS profile, bundle, team, expiry and distribution identity', signing)
    check('App Store Connect app, processed builds and tester groups', apple)
    token = check('Firebase service account authentication', google)
    if token:
        with tempfile.TemporaryDirectory(dir=ENV['RUNNER_TEMP']) as temp:
            check('Firebase app identifier', lambda: firebase(token, Path(temp)))
    raise SystemExit(1 if FAILED else 0)
