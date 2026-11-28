import { HttpServer } from '../../../http';
import request from 'supertest';
import * as DBAPI from '../../../db';

describe('Auth implementation: local login', () => {
    let httpServer: HttpServer | null = null;

    afterAll(async () => {
        await HttpServer.shutdown();
    });

    test('initialize', async () => {
        httpServer = await HttpServer.getInstance();
        expect(httpServer).toBeTruthy();
    });

    test('should work with correct user credentials', async () => {
        const randomNumber: number = Math.random() * 100000000;
        const userInput = {
            Name: 'Test User',
            EmailAddress: 'test-' + randomNumber + '@si.edu',
            SecurityID: 'SECURITY_ID',
            Active: true,
            DateActivated: new Date(),
            DateDisabled: null,
            WorkflowNotificationTime: new Date(),
            EmailSettings: 0,
            idUser: 0,
            SlackID: ''
        };

        const user = new DBAPI.User(userInput);
        expect(user).toBeTruthy();

        if (user) {
            expect(await user.create()).toBeTruthy();
            expect(user.idUser).toBeGreaterThan(0);
        }

        const authBody = {
            email: userInput.EmailAddress,
            password: userInput.EmailAddress
        };

        if (httpServer) {
            const { body } = await request(httpServer.app).post('/auth/login').send(authBody).expect(200);
            expect(body.success).toBe(true);
        }
    });

    test('should fail with incorrect credentials', async () => {
        const userInput = {
            Name: 'Test User',
            EmailAddress: 'test@si.edu',
            SecurityID: 'SECURITY_ID',
            Active: true,
            DateActivated: new Date(),
            DateDisabled: null,
            WorkflowNotificationTime: new Date(),
            EmailSettings: 0,
            idUser: 0,
            SlackID: ''
        };

        const user = new DBAPI.User(userInput);
        expect(user).toBeTruthy();
        if (user) {
            expect(await user.create()).toBeTruthy();
            expect(user.idUser).toBeGreaterThan(0);
        }

        const authBody = {
            email: userInput.EmailAddress,
            password: 'incorrect-password'
        };

        if (httpServer) {
            const { body } = await request(httpServer.app).post('/auth/login').send(authBody).expect(200);
            expect(body.success).toBe(false);
            expect(body.message).toBeTruthy();
        }
    });

    test('should fail with invalid credentials', async () => {
        const authBody = {
            email: null,
            password: null
        };

        expect(httpServer).toBeTruthy();
        if (httpServer) {
            const response = await request(httpServer.app).post('/auth/login').send(authBody).expect(500);
            expect(response.accepted).toBe(false);
        }
    });
});
