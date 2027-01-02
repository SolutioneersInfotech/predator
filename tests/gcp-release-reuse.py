import copy,datetime as dt,hashlib,importlib.util,io,os,sys,tarfile,tempfile,unittest
from unittest.mock import patch
from pathlib import Path
root=Path(__file__).resolve().parents[1];spec=importlib.util.spec_from_file_location('release_reuse',root/'scripts/verify-gcp-release-reuse.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Reuse(unittest.TestCase):
 def setUp(self):
  self.repo='SolutioneersInfotech/predator';self.repo_id=1050382640;self.sha='a'*40;self.source=123;self.current=456;self.art_id=789;self.now=dt.datetime(2027,1,2,tzinfo=dt.timezone.utc)
  identity={'id':self.repo_id,'full_name':self.repo};self.workflow={'id':470087521,'path':m.WORKFLOW_PATH,'state':'active'}
  self.run={'id':self.source,'workflow_id':self.workflow['id'],'path':m.WORKFLOW_PATH,'head_branch':'testing','head_sha':self.sha,'status':'completed','conclusion':'failure','event':'push','repository':dict(identity),'head_repository':dict(identity),'run_attempt':2}
  self.artifact={'id':self.art_id,'expired':False,'expires_at':'2027-01-06T00:00:00Z','size_in_bytes':4096,'name':'predator-123-1','workflow_run':{'id':self.source,'head_branch':'testing','head_sha':self.sha,'repository_id':self.repo_id,'head_repository_id':self.repo_id}}
  self.jobs={'total_count':2,'jobs':[{'name':'package','status':'completed','conclusion':'success','run_id':self.source,'run_attempt':1,'head_sha':self.sha},{'name':'deploy','status':'completed','conclusion':'failure','run_id':self.source,'run_attempt':1,'head_sha':self.sha}]}
 def verify(self,**overrides):
  args=dict(repo=self.repo,repo_id=self.repo_id,target=self.sha,current_run=self.current,source_id=self.source,artifact_id=self.art_id,workflow=self.workflow,run=self.run,artifact=self.artifact,job_response=self.jobs,now=self.now);args.update(overrides);return m.validate_source(**args)
 def test_original_successful_package_is_distinct_from_staged_only_deploy(self):
  self.assertEqual(self.verify(),1);self.assertEqual(self.verify(run={**self.run,'path':m.WORKFLOW_PATH+'@testing'}),1)
 def test_wrong_run_artifact_or_attempt_rejected(self):
  for field,val in [('head_sha','b'*40),('head_branch','main'),('path','other.yml'),('path',m.WORKFLOW_PATH+'@main'),('workflow_id',99),('status','in_progress'),('event','pull_request'),('id',999),('conclusion','cancelled')]:
   with self.subTest(field=field),self.assertRaises(m.Refused):self.verify(run={**self.run,field:val})
  for field,val in [('expired',True),('name','predator-123-3'),('id',999),('size_in_bytes',0),('expires_at','2027-01-01T00:00:00Z'),('workflow_run',{**self.artifact['workflow_run'],'head_repository_id':999})]:
   with self.subTest(field=field),self.assertRaises(m.Refused):self.verify(artifact={**self.artifact,field:val})
  for field,val in [('conclusion','failure'),('run_attempt',2),('head_sha','b'*40),('run_id',999)]:
   bad=copy.deepcopy(self.jobs);bad['jobs'][0][field]=val
   with self.subTest(field=field),self.assertRaises(m.Refused):self.verify(job_response=bad)
  for other in [{'repo':'other/project'},{'current_run':self.source},{'workflow':{**self.workflow,'path':'wrong.yml'}},{'job_response':{'jobs':[],'total_count':2}}]:
   with self.assertRaises(m.Refused):self.verify(**other)
 def test_reuse_requires_new_dispatch_first_attempt_and_all_exact_inputs(self):
  env={'GITHUB_REPOSITORY':self.repo,'GITHUB_REPOSITORY_ID':str(self.repo_id),'SOURCE_RUN_ID':str(self.source),'SOURCE_ARTIFACT_ID':str(self.art_id),'SOURCE_ARCHIVE_DIGEST':'b'*64,'TARGET':self.sha,'GITHUB_SHA':self.sha,'GITHUB_RUN_ID':str(self.current),'GITHUB_EVENT_NAME':'workflow_dispatch','GITHUB_REF':'refs/heads/testing','GITHUB_RUN_ATTEMPT':'1'}
  for drift in ({'GITHUB_RUN_ATTEMPT':'2'},{'GITHUB_EVENT_NAME':'push'},{'GITHUB_REF':'refs/heads/main'},{'GITHUB_SHA':'c'*40},{'SOURCE_ARTIFACT_ID':''}):
   with self.subTest(drift=drift),patch.dict(os.environ,{**env,**drift},clear=True),patch.object(sys,'argv',['verify-gcp-release-reuse.py','metadata']),patch.object(m,'api',side_effect=AssertionError('unexpected API access')):
    with self.assertRaises(m.Refused):m.main()
 def test_pinned_id_download_extracts_to_exact_root_and_safe_numeric_ids(self):
  workflow=(root/'.github/workflows/gcp-release.yml').read_text();reuse=workflow.split("      - if: steps.reuse.outputs.reuse == 'true'",1)[1].split("      - if: steps.reuse.outputs.reuse != 'true'",1)[0]
  self.assertIn('artifact-ids: ${{ steps.reuse.outputs.source_artifact_id }}',reuse)
  self.assertIn('merge-multiple: true',reuse);self.assertIn('path: ${{ runner.temp }}/predator-reuse-${{ github.run_id }}-${{ github.run_attempt }}',reuse)
  self.assertEqual(m.numeric('18410490092'),18410490092)
  for bad in ('9007199254740992','-1','1,2','0','001'):
   with self.assertRaises(m.Refused):m.numeric(bad)
 def archive(self,directory,sha,duplicate=False):
  path=directory/'release.tgz'
  with tarfile.open(path,'w:gz') as t:
   release=(sha+'\n').encode();member=tarfile.TarInfo('RELEASE');member.size=len(release);t.addfile(member,io.BytesIO(release))
   if duplicate:t.addfile(member,io.BytesIO(release))
   data=b'fixture';member=tarfile.TarInfo('dist/demo.js');member.size=len(data);t.addfile(member,io.BytesIO(data))
  return hashlib.sha256(path.read_bytes()).hexdigest()
 def test_exact_archive_bytes_copied_without_repackaging(self):
  with tempfile.TemporaryDirectory() as tmp:
   directory=Path(tmp)/'artifact';directory.mkdir();digest=self.archive(directory,self.sha);out=Path(tmp)/'release.tgz';m.verify_archive(directory,digest,self.sha,out)
   self.assertEqual(out.read_bytes(),(directory/'release.tgz').read_bytes())
   with self.assertRaises(m.Refused):m.verify_archive(directory,digest,self.sha,out)
 def test_wrong_digest_release_duplicate_and_extra_file_refused(self):
  for kind in ('digest','release','duplicate','extra'):
   with self.subTest(kind=kind),tempfile.TemporaryDirectory() as tmp:
    directory=Path(tmp)/'artifact';directory.mkdir();digest=self.archive(directory,'b'*40 if kind=='release' else self.sha,kind=='duplicate');out=Path(tmp)/'release.tgz'
    if kind=='extra':(directory/'extra').write_bytes(b'x')
    with self.assertRaises(m.Refused):m.verify_archive(directory,'f'*64 if kind=='digest' else digest,self.sha,out)
    self.assertFalse(out.exists())
if __name__=='__main__':unittest.main()
