Microsoft Visual C++ runtime files
==================================

Version 14.52.37032.0, unmodified. They were copied from the Windows System32 folder of a computer that has the
Microsoft Visual C++ Redistributable installed. Each file still carries Microsoft's digital signature, which Windows
reports as valid (signer: Microsoft Windows Software Compatibility Publisher).

What the client does with them: before it starts a bundled Python program (speech recognition, the backend, the voice),
it copies each file below next to that program's python.exe if the file is not there yet. Programs that were built
with a recent Visual C++ compiler then start even on a computer whose own runtime is old or missing. A file that
already exists is never replaced, and nothing is written to the Windows folder.

SHA-256
-------
8c8e27cc564cfab52167b41cf3f6d9eed6ece7b5c65067eb838db1845f8a8ce7  concrt140.dll
f4e03fd1479712e9224d7a9ff10bfe03a91718639985cbfaf25dbe374d55c09f  msvcp140.dll
aca2dcb3244aed066f3da13e69976ec9eb5645802d6b8cdf58c562688067c94c  msvcp140_1.dll
034d1a1258ecaa8f0a8ae37704948d60319814540f8efd125ad8a0e8d214619b  msvcp140_2.dll
64847efbac073ce862be9ddd129e14c73383f56aafd032e5d8ec0852f8cc3780  msvcp140_atomic_wait.dll
e53563a7b7c635845ccbd04346068bf99354578c903037fbf765cac3b37c7fe3  msvcp140_codecvt_ids.dll
1242c71e5f96a6b7a3ed2454ae89ef1178cfc757425b863721373f28ec9f1097  vcomp140.dll
9d12c295fba8685169363c04bc6fccf59b411056a9e7ba4fb0c9925890c949f0  vcruntime140.dll
89dacbd95c48e636dce8fccb5c67aa47db4fd1af4b83c6c8dcad3539173446e2  vcruntime140_1.dll
915055562fbc98a5bda789f95d78e897e7c1da5ee51449c3f75d51fac22759da  vcruntime140_threads.dll
