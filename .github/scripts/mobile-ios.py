"""Export and verify an App Store Connect IPA, then upload only to TestFlight."""
import hashlib
import json
import os
import plistlib
import re
import secrets
import subprocess
import tempfile
from base64 import b64decode
from pathlib import Path

APP = 'com.dotobokuri.fleet.mobile'
ENV = os.environ


def require(condition):
    if not condition:
        raise ValueError('unexpected release metadata')


def run(*args):
    # Do not put signing names, credentials, paths or altool response bodies in CI logs.
    stderr = subprocess.STDOUT if args[:2] == ('xcrun', 'altool') else subprocess.PIPE
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=stderr).stdout


def verify(ipa, work, profile, team, identity):
    run('ditto', '-x', '-k', ipa, work / 'verify')
    app, = (work / 'verify/Payload').glob('*.app')
    run('codesign', '--verify', '--deep', '--strict', app)
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    require(info['CFBundleIdentifier'] == APP)
    require(info['CFBundleShortVersionString'] == ENV['MOBILE_VERSION'])
    require(info['CFBundleVersion'] == ENV['BUILD_NUMBER'])
    require(info['ITSAppUsesNonExemptEncryption'] is False)
    require(info['CFBundleIcons']['CFBundlePrimaryIcon']['CFBundleIconName'] == 'AppIcon')
    require((app / 'PrivacyInfo.xcprivacy').is_file())
    require((app / 'main.jsbundle').is_file())
    require((app / 'console/index.html').is_file())
    require((app / 'console/manifest.json').is_file())
    require((app / 'embedded.mobileprovision').read_bytes() == profile.read_bytes())
    ent = plistlib.loads(run('codesign', '-d', '--entitlements', '-', '--xml', app))
    require(ent['application-identifier'] == team + '.' + APP)
    require(ent.get('get-task-allow', False) is False)
    run('codesign', '-d', f'--extract-certificates={work}/leaf', app)
    require(hashlib.sha1((work / 'leaf0').read_bytes()).hexdigest().upper() == identity)


def export(work):
    cert = work / 'dist.p12'
    cert.write_bytes(b64decode(ENV.pop('CERT')))
    profile = work / 'profile.mobileprovision'
    profile.write_bytes(b64decode(ENV.pop('PROFILE')))
    metadata = plistlib.loads(run('security', 'cms', '-D', '-i', profile))
    team, = metadata['TeamIdentifier']
    uuid = metadata['UUID']
    require(metadata['Entitlements']['application-identifier'] == team + '.' + APP)
    require(re.fullmatch('[A-Fa-f0-9-]{36}', uuid))
    profiles = Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
    profiles.mkdir(parents=True, exist_ok=True)
    installed = profiles / (uuid + '.mobileprovision')
    chain = work / 'fleet.keychain-db'
    password = secrets.token_hex(32)
    previous = re.findall(r'"([^"]+)"', run('security', 'list-keychains', '-d', 'user').decode())
    run('security', 'create-keychain', '-p', password, chain)
    try:
        run('security', 'unlock-keychain', '-p', password, chain)
        run('security', 'set-keychain-settings', '-lut', '3600', chain)
        run('security', 'import', cert, '-k', chain, '-P', ENV.pop('CERT_PW'), '-T', '/usr/bin/codesign')
        run('security', 'set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, chain)
        run('security', 'list-keychains', '-d', 'user', '-s', chain, *previous)
        identities = run('security', 'find-identity', '-v', '-p', 'codesigning', chain).decode()
        identity, = re.findall(r'([A-F0-9]{40}) "Apple Distribution:', identities)
        settings = {'method': 'app-store-connect', 'destination': 'export', 'signingStyle': 'manual',
                    'teamID': team, 'signingCertificate': identity, 'provisioningProfiles': {APP: uuid},
                    'manageAppVersionAndBuildNumber': False}
        options = work / 'export.plist'
        options.write_bytes(plistlib.dumps(settings))
        print('Exporting archive with the existing distribution identity')
        with installed.open('xb') as destination:
            destination.write(profile.read_bytes())
        try:
            run('xcodebuild', '-exportArchive', '-archivePath', Path(ENV['RUNNER_TEMP']) / 'Fleet.xcarchive',
                '-exportPath', work / 'export', '-exportOptionsPlist', options)
        finally:
            installed.unlink()
        ipa, = (work / 'export').glob('*.ipa')
        print('Verifying IPA signature, profile, entitlements, identifier and version')
        verify(ipa, work, profile, team, identity)
        return ipa
    finally:
        try:
            run('security', 'list-keychains', '-d', 'user', '-s', *previous)
        finally:
            run('security', 'delete-keychain', chain)


def upload(ipa, work):
    key_id = ENV['ASC_KEY_ID']
    require(re.fullmatch('[A-Za-z0-9]+', key_id))
    (work / f'AuthKey_{key_id}.p8').write_bytes(b64decode(ENV.pop('ASC_KEY')))
    ENV['API_PRIVATE_KEYS_DIR'] = str(work)
    print('Verified IPA; uploading to TestFlight')
    output = run('xcrun', 'altool', '--upload-app', '--type', 'ios', '--file', ipa,
                 '--apiKey', key_id, '--apiIssuer', ENV['ASC_ISSUER_ID'], '--output-format', 'json')
    reply = json.loads(output[output.index(b'{'):output.rindex(b'}') + 1])
    require(not reply.get('product-errors'))
    print('TestFlight upload accepted; processing and group assignment follow separately')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        require(ENV['GITHUB_REF'] == 'refs/heads/canary' and ENV['TARGET'] in ('both', 'ios'))
        with tempfile.TemporaryDirectory(dir=ENV['RUNNER_TEMP']) as folder:
            work = Path(folder)
            upload(export(work), work)
    except Exception as error:
        raise SystemExit('iOS release failed: ' + type(error).__name__) from None
