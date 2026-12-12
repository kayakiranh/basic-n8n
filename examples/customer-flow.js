// Embedded example for file:// use. The same workspace is available as customer-flow.json.
window.APIFlowExample = {
  "schemaVersion": 1,
  "name": "Customer account workflow",
  "description": "Map a session and one selected account into a test transfer.",
  "documents": [
    {
      "id": "identity",
      "name": "Example Identity API",
      "spec": {
        "openapi": "3.0.3",
        "info": {
          "title": "Example Identity API",
          "version": "1.0.0"
        },
        "paths": {
          "/login": {
            "post": {
              "summary": "Create a test session",
              "requestBody": {
                "required": true,
                "content": {
                  "application/json": {
                    "schema": {
                      "type": "object",
                      "properties": {
                        "username": {
                          "type": "string"
                        },
                        "password": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "username",
                        "password"
                      ]
                    }
                  }
                }
              },
              "responses": {
                "200": {
                  "description": "Response",
                  "content": {
                    "application/json": {
                      "schema": {
                        "type": "object",
                        "properties": {
                          "accessToken": {
                            "type": "string"
                          },
                          "customerId": {
                            "type": "integer"
                          }
                        },
                        "required": []
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    {
      "id": "accounts",
      "name": "Example Accounts API",
      "spec": {
        "swagger": "2.0",
        "info": {
          "title": "Example Accounts API",
          "version": "1.0.0"
        },
        "produces": [
          "application/json"
        ],
        "consumes": [
          "application/json"
        ],
        "paths": {
          "/customers/{customerId}/accounts": {
            "get": {
              "summary": "List customer accounts",
              "parameters": [
                {
                  "name": "customerId",
                  "in": "path",
                  "required": true,
                  "type": "integer"
                }
              ],
              "responses": {
                "200": {
                  "description": "Accounts",
                  "schema": {
                    "$ref": "#/definitions/AccountList"
                  }
                }
              }
            }
          },
          "/transfers": {
            "post": {
              "summary": "Create transfer in test",
              "parameters": [
                {
                  "name": "payload",
                  "in": "body",
                  "required": true,
                  "schema": {
                    "$ref": "#/definitions/Transfer"
                  }
                }
              ],
              "responses": {
                "201": {
                  "description": "Accepted",
                  "schema": {
                    "type": "object",
                    "properties": {
                      "accepted": {
                        "type": "boolean"
                      }
                    },
                    "required": []
                  }
                },
                "400": {
                  "description": "Rejected"
                }
              }
            }
          }
        },
        "definitions": {
          "AccountList": {
            "type": "object",
            "properties": {
              "accounts": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string"
                    },
                    "accountNo": {
                      "type": "string"
                    }
                  },
                  "required": []
                }
              }
            },
            "required": []
          },
          "Transfer": {
            "allOf": [
              {
                "type": "object",
                "properties": {
                  "source": {
                    "type": "object",
                    "properties": {
                      "accountNo": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "accountNo"
                    ]
                  }
                },
                "required": [
                  "source"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "number"
                  },
                  "metadata": {
                    "type": "object",
                    "properties": {
                      "urgent": {
                        "type": "boolean"
                      },
                      "reference": {
                        "type": "string",
                        "x-nullable": true
                      }
                    },
                    "required": []
                  },
                  "optional1": {
                    "type": "string"
                  },
                  "optional2": {
                    "type": "string"
                  },
                  "optional3": {
                    "type": "string"
                  },
                  "optional4": {
                    "type": "string"
                  },
                  "optional5": {
                    "type": "string"
                  },
                  "optional6": {
                    "type": "string"
                  },
                  "optional7": {
                    "type": "string"
                  },
                  "optional8": {
                    "type": "string"
                  },
                  "optional9": {
                    "type": "string"
                  },
                  "optional10": {
                    "type": "string"
                  },
                  "optional11": {
                    "type": "string"
                  },
                  "optional12": {
                    "type": "string"
                  },
                  "optional13": {
                    "type": "string"
                  },
                  "optional14": {
                    "type": "string"
                  },
                  "optional15": {
                    "type": "string"
                  },
                  "optional16": {
                    "type": "string"
                  },
                  "optional17": {
                    "type": "string"
                  },
                  "optional18": {
                    "type": "string"
                  },
                  "optional19": {
                    "type": "string"
                  },
                  "optional20": {
                    "type": "string"
                  },
                  "optional21": {
                    "type": "string"
                  },
                  "optional22": {
                    "type": "string"
                  }
                },
                "required": [
                  "amount"
                ]
              }
            ]
          }
        }
      }
    }
  ],
  "environments": [
    {
      "id": "test",
      "name": "TEST",
      "bases": {},
      "headers": {},
      "variables": {},
      "auth": {},
      "credentials": false
    }
  ],
  "activeEnvironment": "test",
  "nodes": [
    {
      "id": "login",
      "doc": "identity",
      "path": "/login",
      "method": "POST",
      "x": 42,
      "y": 56,
      "mappings": [
        {
          "kind": "manual",
          "location": "body",
          "path": [
            "username"
          ],
          "prefix": false,
          "value": "test-user"
        },
        {
          "kind": "secret",
          "location": "body",
          "path": [
            "password"
          ],
          "prefix": false,
          "key": "loginPassword"
        }
      ],
      "allowInvalid": false
    },
    {
      "id": "accounts-list",
      "doc": "accounts",
      "path": "/customers/{customerId}/accounts",
      "method": "GET",
      "x": 190,
      "y": 173,
      "mappings": [
        {
          "kind": "response",
          "location": "header",
          "path": [
            "Authorization"
          ],
          "prefix": true,
          "source": "login",
          "sourcePath": [
            "accessToken"
          ]
        },
        {
          "kind": "response",
          "location": "path",
          "path": [
            "customerId"
          ],
          "prefix": false,
          "source": "login",
          "sourcePath": [
            "customerId"
          ]
        }
      ],
      "allowInvalid": false
    },
    {
      "id": "transfer",
      "doc": "accounts",
      "path": "/transfers",
      "method": "POST",
      "x": 339,
      "y": 290,
      "mappings": [
        {
          "kind": "response",
          "location": "header",
          "path": [
            "Authorization"
          ],
          "prefix": true,
          "source": "login",
          "sourcePath": [
            "accessToken"
          ]
        },
        {
          "kind": "response",
          "location": "body",
          "path": [
            "source",
            "accountNo"
          ],
          "prefix": false,
          "source": "accounts-list",
          "sourcePath": [
            "accounts",
            {
              "key": "type",
              "value": "CHECKING"
            },
            "accountNo"
          ]
        },
        {
          "kind": "manual",
          "location": "body",
          "path": [
            "amount"
          ],
          "prefix": false,
          "value": 0
        },
        {
          "kind": "manual",
          "location": "body",
          "path": [
            "metadata",
            "urgent"
          ],
          "prefix": false,
          "value": false
        },
        {
          "kind": "manual",
          "location": "body",
          "path": [
            "metadata",
            "reference"
          ],
          "prefix": false,
          "value": null
        }
      ],
      "allowInvalid": false
    }
  ],
  "links": [
    {
      "from": "login",
      "to": "accounts-list"
    },
    {
      "from": "accounts-list",
      "to": "transfer"
    }
  ],
  "settings": {
    "stopOnError": true,
    "timeout": 10000
  }
};
