#!/usr/bin/env python3
"""Check Vercel deployment details via API."""
import json, urllib.request, os, sys

token = os.environ.get('VERCEL_TOKEN')
if not token:
    token = os.environ.get('VERCEL_API_TOKEN')
if not token:
    print("NO VERCEL TOKEN FOUND")
    sys.exit(1)

team_id = "team_0iNdOy2hyvquuyM1KvKjKtBm"
project_id = "prj_x93C84AlbJod4jUolvzZG3WGurys"
deployment_id = "dpl_EqjaYqADq4DzK53RLFva66tAr6Ee"

url = f"https://api.vercel.com/v11/deployments/{deployment_id}?teamId={team_id}"
req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
resp = urllib.request.urlopen(req)
data = json.loads(resp.read())

meta = data.get('meta', {})
print("=== META ===")
for k, v in sorted(meta.items()):
    print(f"  {k}: {v}")

print("\n=== CREATOR ===")
creator = data.get('creator', {})
for k, v in sorted(creator.items()):
    print(f"  {k}: {v}")

print(f"\n=== OTHER ===")
print(f"  name: {data.get('name')}")
print(f"  target: {data.get('target')}")
print(f"  state: {data.get('state')}")
print(f"  createdAt: {data.get('createdAt')}")
print(f"  buildingAt: {data.get('buildingAt')}")
print(f"  ready: {data.get('ready')}")
