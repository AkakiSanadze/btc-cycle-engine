#!/usr/bin/env python3
import json, urllib.request, os

token = os.environ.get('VERCEL_TOKEN')
team_id = "team_0iNdOy2hyvquuyM1KvKjKtBm"
project_id = "prj_x93C84AlbJod4jUolvzZG3WGurys"

url = f"https://api.vercel.com/v11/deployments?projectId={project_id}&limit=10&teamId={team_id}"
req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
resp = urllib.request.urlopen(req)
data = json.loads(resp.read())

for dep in data.get('deployments', []):
    meta = dep.get('meta', {})
    creator = dep.get('creator', {})
    print(f"UID: {dep.get('uid')}")
    print(f"  Creator: {creator.get('username')} / {creator.get('email')}")
    print(f"  State: {dep.get('state')}")
    print(f"  Git Org: {meta.get('githubCommitOrg')}")
    print(f"  Git Repo: {meta.get('githubCommitRepo')}")
    print(f"  Git Ref: {meta.get('githubCommitRef')}")
    print(f"  Commit: {meta.get('githubCommitMessage')} ({meta.get('githubCommitSha', '')[:8]})")
    print(f"  Created: {dep.get('createdAt')}")
    print("---")
