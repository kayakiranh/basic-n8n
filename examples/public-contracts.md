# Public contract regression references

These sources are public example contracts, not verified live APIs. Importing them does not execute API operations.

| Format | Source | Raw URL |
| --- | --- | --- |
| SOAP | Parasoft Calculator | https://raw.githubusercontent.com/dex4er/soapcli/master/examples/calculator.wsdl |
| SOAP | Weather | https://raw.githubusercontent.com/loopbackio/strong-soap/master/example/wsdls/weather.wsdl |
| SOAP | Calculator element refs | https://raw.githubusercontent.com/phikll12/calculator/master/calculartor |
| OpenAPI 3.0 | Petstore | https://raw.githubusercontent.com/readmeio/oas-examples/main/3.0/json/petstore.json |
| OpenAPI 3.1 | Petstore | https://raw.githubusercontent.com/readmeio/oas-examples/main/3.1/json/petstore.json |
| OpenAPI 3.0 | ReadMe extensions / HTTPBin | https://raw.githubusercontent.com/readmeio/oas-examples/main/3.0/json/readme-extensions.json |
| Swagger 2.0 | Swagger Codegen Petstore | https://raw.githubusercontent.com/swagger-api/swagger-codegen/master/modules/swagger-codegen/src/test/resources/2_0/petstore.json |
| Swagger 2.0 | Simple Petstore | https://raw.githubusercontent.com/RicoSuter/swagger-spec/master/examples/v2.0/json/petstore-simple.json |
| Swagger 2.0 | Azure HTTPBin | https://raw.githubusercontent.com/Azure/api-management-samples/master/apis/httpbin.swagger.json |

Expected contract checks:
- Calculator add: /x and /y requests, /Result response.
- Weather forecast: /ZIP request; /GetCityForecastByZIPResult/ForecastResult/Forecast/0/Date response.
- Calculator element refs: /Num1, /Num2, /data, /statusCode, /message.
- Petstore: nested DTOs, arrays and form request fields; file fields are inspection-only.
- HTTPBin: many endpoints intentionally have no declared response schema. Use a captured response or add an example; do not invent response properties.
- A successful import does not prove the service is reachable, safe to execute, or CORS-enabled. Public contracts may reference unavailable endpoints. 

## DNE Calculator (external XSD)

- WSDL: https://raw.githubusercontent.com/sriharsha-ved/CalculatorWS/master/DNE-Calculator.wsdl
- XSD: https://raw.githubusercontent.com/sriharsha-ved/CalculatorWS/master/DNE-Calculator_InlineSchema1.xsd
- Expected: Add, Subtract, Multiply and Divide under both SOAP 1.1 and 1.2. Every request has intA/intB, every response has its operation-specific Result field. Generated XML should use http://tempuri.org/ as operation namespace and the selected SOAP envelope version. The SOAP 1.2 address is a relative proxy path and is not a verified callable service from GitHub Raw; the SOAP 1.1 address uses HTTP and may be blocked by browser mixed-content/CORS policies.
