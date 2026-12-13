"use strict";
(() => {
  const A = APIFlow;
  const cases = [
    {name:"DNE Calculator",url:"https://raw.githubusercontent.com/sriharsha-ved/CalculatorWS/master/DNE-Calculator.wsdl",ops:8,request:8,response:8},
    {name:"Parasoft Calculator",url:"https://raw.githubusercontent.com/dex4er/soapcli/master/examples/calculator.wsdl",ops:4,request:4,response:4},
    {name:"OpenAPI 3.1 Petstore",url:"https://raw.githubusercontent.com/readmeio/oas-examples/main/3.1/json/petstore.json",ops:20,request:18,response:9},
    {name:"Swagger 2.0 Petstore",url:"https://raw.githubusercontent.com/swagger-api/swagger-codegen/master/modules/swagger-codegen/src/test/resources/2_0/petstore.json",ops:20,request:18,response:8}
  ];
  const out = document.getElementById("regression-output");
  const run = document.getElementById("regression-run");
  const mode = document.getElementById("regression-mode");
  const assert = (ok,message)=>{if(!ok)throw Error(message);};
  const log = line=>{out.textContent+=line+"\n";};
  run.onclick = async ()=>{
    run.disabled=mode.disabled=true;
    out.textContent="";
    A.setTransportMode(mode.value);
    let passed=0;
    try {
      for (const test of cases) {
        log("\n"+test.name);
        try {
          const document = await A.loadApi(test.url);
          const api = A.inspect({name:test.name,...document});
          assert(api.endpoints.length===test.ops,"Unexpected operation count: "+api.endpoints.length);
          let requestCount=0,responseCount=0;
          for (const op of api.endpoints) {
            const request=A.requestTemplate(op);
            if(op.request.length)requestCount++;
            const variants=op.responses.filter(v=>!v.noBody&&!v.undocumented&&!v.rawOnly&&v.fields.length);
            if(variants.length)responseCount++;
            for(const variant of variants) {
              const preview=A.responsePreview(op,variant);
              assert(typeof preview==="string","Missing generated response preview: "+op.name);
              if(op.soap) {
                const xml=A.encodeSoap(op,request.body,new Headers(),true);
                assert(A.normalizeSoapRequestXml(op,xml)===xml,"Invalid SOAP request: "+op.name);
                const decoded=A.decodeSoap(op,preview);
                assert(!decoded.fault,"SOAP preview decode failed: "+op.name);
                const fields=A.exampleFields(decoded.data,true);
                for(const field of variant.fields.filter(f=>f.path.length===1)) {
                  assert(fields.some(f=>A.pointer(f.path)===A.pointer(field.path)),"Missing SOAP response path: "+A.pointer(field.path));
                }
              } else A.parse(preview);
            }
            log(op.method+" "+(op.soap?op.name+" SOAP "+op.soap.version:op.path)+" | request fields: "+op.request.length+" | response: "+(variants.length?variants.map(v=>v.status+" "+v.fields.length+" fields").join(", "):"not documented"));
          }
          assert(requestCount===test.request,"Request coverage changed: "+requestCount);
          assert(responseCount===test.response,"Response coverage changed: "+responseCount);
          for(const warning of api.warnings)log("Note: "+warning);
          log("PASS "+test.ops+" operations; "+responseCount+" documented structured responses");
          passed++;
        } catch(error) {log("FAIL: "+error.message);}
      }
      log("\n"+passed+"/"+cases.length+" contracts passed. No live service operations executed.");
    } finally {run.disabled=mode.disabled=false;}
  };
})();
