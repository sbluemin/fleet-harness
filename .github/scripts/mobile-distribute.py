"""Deliver verified builds to existing tester groups. No store or beta review submission."""
import json
import os
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen

from mobile_preflight import (APP, ASC, ENV, FAILED, api, apk_digest, apple_token, check,
                              command, google, names, require, store_digest, testflight_target)

VERSION = ENV['MOBILE_VERSION']
BUILD = ENV['BUILD_NUMBER']


def android():
    tools = Path(ENV['ANDROID_HOME']) / 'build-tools/36.0.0'
    apk = Path('runtime/fleet-mobile/dist/fleet-mobile-release.apk')
    badging = command(tools / 'aapt', 'dump', 'badging', apk).decode()
    require(badging.startswith(f"package: name='{APP}' versionCode='{BUILD}' versionName='{VERSION}'"))
    require('application-debuggable' not in badging)
    require(apk_digest(tools, apk) == store_digest(Path(ENV['FLEET_ANDROID_KEYSTORE'])))
    print('PASS: APK identity, version, non-debuggable manifest and release signer')

    token = google()
    app = ENV['FIREBASE_APP_ID']
    groups = sorted(names('FIREBASE_TESTER_GROUPS'))
    target = f"projects/{app.split(':')[1]}/apps/{app}/releases"
    origin = 'https://firebaseappdistribution.googleapis.com'
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/octet-stream',
               'X-Goog-Upload-Protocol': 'raw', 'X-Goog-Upload-File-Name': apk.name}
    request = Request(f'{origin}/upload/v1/{target}:upload', data=apk.read_bytes(), headers=headers)
    with urlopen(request, timeout=300) as response:
        operation = json.load(response)
    print('Firebase upload accepted; checking processing')
    for _ in range(60):
        if operation.get('done'):
            break
        time.sleep(5)
        operation = api(origin + '/v1/' + operation['name'], token)
    release = operation['response']['release']
    require(release['name'].startswith(target + '/'))
    require(release['displayVersion'] == VERSION and release['buildVersion'] == BUILD)
    require(release.get('testingUri'))
    api(origin + '/v1/' + release['name'] + ':distribute', token, {'groupAliases': groups})
    print(f'PASS: Firebase confirmed distribution to {len(groups)} existing groups and returned a testing link')


def testflight():
    query, groups = testflight_target()
    path = ASC + 'builds' + query + f'&filter[preReleaseVersion.version]={VERSION}&filter[version]={BUILD}'
    for _ in range(90):
        data = api(path, apple_token())['data']
        if data:
            build, = data
            state = build['attributes']['processingState']
            require(state in ('PROCESSING', 'VALID'))
            if state == 'VALID':
                break
        time.sleep(20)
    else:
        raise TimeoutError('TestFlight processing')
    require(not build['attributes']['expired'])
    print('PASS: TestFlight build processed')
    bid = build['id']
    token = apple_token()
    for group in groups:
        base = ASC + 'betaGroups/' + group

        def assigned():
            members = api(base + '/builds?limit=200', token)['data']
            return any(b['id'] == bid for b in members)

        if not assigned():
            request = Request(base + '/relationships/builds',
                              data=json.dumps({'data': [{'type': 'builds', 'id': bid}]}).encode(),
                              headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            with urlopen(request, timeout=45) as response:
                require(response.status == 204)
        for _ in range(12):
            if assigned():
                break
            time.sleep(5)
        else:
            raise TimeoutError('TestFlight group membership')
    print(f'PASS: TestFlight membership verified for {len(groups)} existing groups')
    for _ in range(24):
        detail = api(ASC + 'builds/' + bid + '/buildBetaDetail', apple_token())['data']
        if detail['attributes']['internalBuildState'] == 'IN_BETA_TESTING':
            print('PASS: TestFlight internal build IN_BETA_TESTING')
            return
        time.sleep(10)
    raise TimeoutError('TestFlight availability')


if __name__ == '__main__':
    platform = sys.argv[1]
    require(os.getenv('GITHUB_REF') == 'refs/heads/canary' and ENV['TARGET'] in (platform, 'both'))
    check(platform + ' tester distribution', {'android': android, 'ios': testflight}[platform])
    raise SystemExit(1 if FAILED else 0)
