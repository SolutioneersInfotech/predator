#!/usr/bin/env python3
"""Verify an explicit same-workflow immutable release reuse. No deployment or
credentials handling. Fresh workflow's existing protected deploy remains unchanged.
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile

WORKFLOW_PATH='.github/workflows/gcp-release.yml'
MAX_ARCHIVE=1024**3
class Refused(Exception):pass
def require(condition):
    if not condition:raise Refused()
def numeric(value):
    require(type(value) is str and re.fullmatch(r'[1-9][0-9]{0,15}',value));n=int(value);require(n<=9007199254740991);return n
def hexv(value,n):return type(value) is str and len(value)==n and re.fullmatch(r'[a-f0-9]+',value) is not None
def api(path):
    # All paths are constructed from the fixed same-repository context and
    # validated numeric IDs. No token, response body or external URL is logged.
    result=subprocess.run(['gh','api',path],capture_output=True,timeout=20)
    require(result.returncode==0 and len(result.stdout)<2*1024**2)
    return json.loads(result.stdout)
def validate_source(repo,repo_id,target,current_run,source_id,artifact_id,workflow,run,artifact,job_response,now):
    require(type(repo) is str and repo.lower()=='solutioneersinfotech/predator' and repo_id==1050382640)
    require(hexv(target,40) and type(source_id) is int and type(artifact_id) is int and source_id>0 and artifact_id>0 and source_id!=current_run)
    require(type(workflow.get('id')) is int and workflow['id']>0 and workflow.get('path')==WORKFLOW_PATH and workflow.get('state')=='active')
    require(run.get('id')==source_id and run.get('workflow_id')==workflow['id'] and run.get('path') in (WORKFLOW_PATH,WORKFLOW_PATH+'@testing') and run.get('head_branch')=='testing' and run.get('head_sha')==target)
    require(run.get('status')=='completed' and run.get('conclusion') in ('success','failure') and run.get('event') in ('push','workflow_dispatch'))
    for item in ('repository','head_repository'):
        identity=run.get(item,{});require(identity.get('id')==repo_id and str(identity.get('full_name','')).lower()==repo.lower())
    require(artifact.get('id')==artifact_id and artifact.get('expired') is False and type(artifact.get('size_in_bytes')) is int and 0<artifact['size_in_bytes']<=MAX_ARCHIVE)
    expiry=dt.datetime.fromisoformat(artifact['expires_at'].replace('Z','+00:00'));require(expiry.tzinfo is not None and expiry>now)
    match=re.fullmatch(r'predator-'+str(source_id)+r'-([1-9][0-9]{0,2})',str(artifact.get('name','')));require(match is not None);attempt=int(match.group(1))
    require(type(run.get('run_attempt')) is int and 1<=attempt<=run['run_attempt'])
    ar=artifact.get('workflow_run',{});require(ar.get('id')==source_id and ar.get('head_branch')=='testing' and ar.get('head_sha')==target and ar.get('repository_id')==repo_id and ar.get('head_repository_id')==repo_id)
    jobs=job_response.get('jobs');require(type(jobs) is list and job_response.get('total_count')==len(jobs) and 0<len(jobs)<=100)
    package=[j for j in jobs if j.get('name')=='package'];require(len(package)==1)
    p=package[0];require(p.get('status')=='completed' and p.get('conclusion')=='success' and p.get('run_id')==source_id and p.get('run_attempt')==attempt and p.get('head_sha')==target)
    return attempt

def verify_archive(directory,expected,target,destination):
    require(hexv(expected,64) and hexv(target,40))
    directory=Path(directory);require(directory.is_dir() and not directory.is_symlink() and directory.resolve(strict=True)==directory.absolute())
    require([p.name for p in directory.iterdir()]==['release.tgz'])
    path=directory/'release.tgz';s=path.lstat();require(stat.S_ISREG(s.st_mode) and not path.is_symlink() and 0<s.st_size<=MAX_ARCHIVE)
    digest=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):digest.update(chunk)
    require(digest.hexdigest()==expected)
    count=0;total=0;entries=0
    with tarfile.open(path,'r:gz') as archive:
        for member in archive:
            entries+=1;total+=member.size;require(member.size>=0 and entries<=200000 and total<MAX_ARCHIVE)
            if member.name=='RELEASE':
                count+=1;require(count==1 and member.isfile() and member.size==41)
                f=archive.extractfile(member);require(f is not None and f.read(42)==(target+'\n').encode())
    require(count==1)
    # Re-upload exactly the checked inner archive bytes, not a rebuilt tar.
    out=Path(destination);require(not out.exists() and not out.is_symlink())
    with path.open('rb') as src,out.open('xb') as dst:shutil.copyfileobj(src,dst,1024*1024)
    copy=hashlib.sha256()
    with out.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):copy.update(chunk)
    require(copy.hexdigest()==expected)


def main():
    repo=os.environ['GITHUB_REPOSITORY'];require(repo.lower()=='solutioneersinfotech/predator')
    source=os.environ.get('SOURCE_RUN_ID','');artifact=os.environ.get('SOURCE_ARTIFACT_ID','');digest=os.environ.get('SOURCE_ARCHIVE_DIGEST','')
    target=os.environ['TARGET'];require(hexv(target,40))
    if sys.argv[1:]==['metadata']:
        if not any((source,artifact,digest)):
            with open(os.environ['GITHUB_OUTPUT'],'a') as f:f.write('reuse=false\n')
            return
        require(all((source,artifact,digest)) and hexv(digest,64) and os.environ['GITHUB_EVENT_NAME']=='workflow_dispatch' and os.environ['GITHUB_REF']=='refs/heads/testing' and os.environ['GITHUB_RUN_ATTEMPT']=='1' and target==os.environ['GITHUB_SHA'])
        source_id=numeric(source);artifact_id=numeric(artifact);current=numeric(os.environ['GITHUB_RUN_ID']);repo_id=numeric(os.environ['GITHUB_REPOSITORY_ID']);require(source_id!=current)
        base='repos/'+repo;workflow=api(base+'/actions/workflows/gcp-release.yml');run=api(base+'/actions/runs/'+str(source_id));art=api(base+'/actions/artifacts/'+str(artifact_id))
        require(api(base+'/branches/testing').get('commit',{}).get('sha')==target)
        name=re.fullmatch(r'predator-'+str(source_id)+r'-([1-9][0-9]{0,2})',str(art.get('name','')));require(name is not None);attempt=int(name.group(1))
        jobs=api(base+'/actions/runs/'+str(source_id)+'/attempts/'+str(attempt)+'/jobs?per_page=100')
        validate_source(repo,repo_id,target,current,source_id,artifact_id,workflow,run,art,jobs,dt.datetime.now(dt.timezone.utc))
        with open(os.environ['GITHUB_OUTPUT'],'a') as f:f.write(f'reuse=true\nsource_run_id={source_id}\nsource_artifact_id={artifact_id}\narchive_digest={digest}\n')
    elif sys.argv[1:]==['archive']:
        require(hexv(digest,64));verify_archive(os.environ['REUSE_DIR'],digest,target,'release.tgz')
    else:raise Refused()

if __name__=='__main__':
    try:main()
    except Exception:sys.exit('::error::Immutable release reuse validation failed; no deployment attempted')
